import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { applyReadings } from "./apply";
import { saveConnection } from "./gmail";
import { loadEmail, saveReview } from "./review";
import { lastChecked, processEmail, rereadEmail, syncOrders, type SyncDeps } from "./sync";
import { createTestDb } from "./testDb";
import { saveVendor } from "./vendors";

// The real thing, wrapped so one test can stand in for an order that changes mid-write.
vi.mock("./apply", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./apply")>();
	return { ...actual, applyReadings: vi.fn(actual.applyReadings) };
});

const KEY = btoa(String.fromCharCode(...new Array(32).fill(7)));
const NOW = new Date("2026-12-19T12:00:00Z");
const b64 = (s: string) =>
	Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// ---------------------------------------------------------------------------
// Fakes: Gmail and EasyPost over fetch, the AI binding and the R2 bucket
// ---------------------------------------------------------------------------

type Mail = {
	id: string;
	from?: string;
	subject?: string;
	body?: string;
	minute?: number;
	files?: { id: string; name: string; type: string; text: string }[];
	payload?: unknown;
};

let mails: Mail[];
/** Gmail paths that answer 500, by substring. */
let broken: string[];
let labels: { id: string; name: string }[];
let tokenReply: () => Response;
let trackerCalls: string[];

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	if (url.hostname === "api.easypost.com") {
		const code = JSON.parse(String(init?.body)).tracker.tracking_code;
		trackerCalls.push(code);
		return json({
			id: `trk_${code}`,
			tracking_code: code,
			status: "in_transit",
			updated_at: "2026-12-19T10:00:00Z"
		});
	}
	if (url.pathname === "/token") return tokenReply();
	const path = url.pathname.replace("/gmail/v1/users/me", "");
	if (broken.some((b) => path.includes(b))) return json({}, 500);
	if (path === "/labels") return json({ labels });
	if (path === "/messages") {
		// Newest first, as Gmail lists them.
		return json({ messages: [...mails].reverse().map((m) => ({ id: m.id })) });
	}
	const [, , id, , attachmentId] = path.split("/");
	const mail = mails.find((m) => m.id === id)!;
	if (attachmentId) {
		return json({ data: b64(mail.files!.find((f) => f.id === attachmentId)!.text) });
	}
	return json({
		id,
		internalDate: String(NOW.getTime() - 864e5 + (mail.minute ?? 0) * 60_000),
		payload: mail.payload ?? {
			mimeType: "multipart/mixed",
			headers: [
				{ name: "From", value: mail.from ?? "REV Robotics <orders@revrobotics.com>" },
				{ name: "Subject", value: mail.subject ?? `Order ${id}` }
			],
			parts: [
				{ mimeType: "text/plain", body: { data: b64(mail.body ?? id) } },
				...(mail.files ?? []).map((f) => ({
					mimeType: f.type,
					filename: f.name,
					body: { attachmentId: f.id, size: f.text.length }
				}))
			]
		}
	});
}) as unknown as typeof fetch;

const answer = (number: string, patch: Record<string, unknown> = {}) => ({
	kind: "order",
	vendor: "REV Robotics",
	order_number: number,
	order_date: "2026-12-18",
	items: [
		{
			name: "NEO Vortex",
			sku: "REV-1",
			quantity: "2",
			unit_price: "$10.00",
			line_total: "",
			unclear: ""
		}
	],
	shipping: "",
	tax: "",
	discount: "",
	total: "$20.00",
	parcels: [],
	delivered: false,
	...patch
});

type Ask = { system: string; user: string };
const bodyOf = (ask: Ask) => ask.user.match(/Body:\n(\S+)/)![1];
/** Answers with orders, or throws; `null` is an unusable answer. */
let reply: (ask: Ask) => unknown[] | null;
let asks: Ask[];
let markdown: (name: string) => { format: string; data?: string; error?: string };
const realRun = async (_model: string, input: { messages: { content: string }[] }) => {
	const ask = { system: input.messages[0].content, user: input.messages[1].content };
	asks.push(ask);
	const orders = reply(ask);
	return { response: orders ? { orders } : "not json" } as { response: unknown };
};
const realMarkdown = async ({ name }: { name: string }) => markdown(name);
const ai = { run: vi.fn(realRun), toMarkdown: vi.fn(realMarkdown) };

let objects: Map<string, Uint8Array>;
const bucket = {
	put: vi.fn(async (key: string, bytes: Uint8Array) => {
		objects.set(key, bytes);
	}),
	get: vi.fn(async (key: string) => {
		const bytes = objects.get(key);
		return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
	})
};

let db: DbInstance;
let clock: Date;
let deps: SyncDeps;

beforeEach(async () => {
	mails = [];
	broken = [];
	labels = [{ id: "L1", name: "orders" }];
	tokenReply = () => json({ access_token: "acc" });
	trackerCalls = [];
	asks = [];
	objects = new Map();
	// Each test email's body is its order number.
	reply = (ask) => [answer(bodyOf(ask))];
	markdown = () => ({ format: "markdown", data: "" });
	vi.clearAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => {});
	db = createTestDb();
	await saveConnection(db, { refreshToken: "r", email: "parts@team.org" }, KEY);
	clock = NOW;
	deps = {
		db,
		fetch: fakeFetch,
		now: () => clock,
		env: {
			GOOGLE_CLIENT_ID: "cid",
			GOOGLE_CLIENT_SECRET: "cs",
			ORDERS_TOKEN_KEY: KEY,
			AI: ai,
			FORMS_BUCKET: bucket as unknown as SyncDeps["env"]["FORMS_BUCKET"]
		}
	};
});
afterEach(() => vi.restoreAllMocks());

const emails = () => db.select().from(table.orderEmails).orderBy(asc(table.orderEmails.receivedAt));
const orders = () => db.select().from(table.orders);
const attachments = () => db.select().from(table.orderEmailAttachments);
async function addEmail(patch: Partial<typeof table.orderEmails.$inferInsert> = {}) {
	const [row] = await db
		.insert(table.orderEmails)
		.values({
			gmailId: crypto.randomUUID(),
			fromAddress: "orders@revrobotics.com",
			subject: "Order",
			receivedAt: NOW,
			bodyText: "S-1",
			createdAt: NOW,
			...patch
		})
		.returning();
	return row;
}
async function addVendor(name: string, emailSources: string, instructions: string) {
	const nameKey = name.toLowerCase().replace(/[^a-z0-9]/g, "");
	const [row] = await db
		.insert(table.orderVendors)
		.values({ name, nameKey, emailSources, instructions, createdAt: NOW })
		.returning();
	return row;
}
async function addPdf(emailId: string, stored = true) {
	const r2Key = `orders/${emailId}/a`;
	await db.insert(table.orderEmailAttachments).values({
		emailId,
		filename: "receipt.pdf",
		contentType: "application/pdf",
		size: 3,
		r2Key
	});
	if (stored) objects.set(r2Key, new Uint8Array([1, 2, 3]));
}
const reload = async (id: string) =>
	(await db.select().from(table.orderEmails).where(eq(table.orderEmails.id, id)))[0];

// ---------------------------------------------------------------------------

describe("syncOrders", () => {
	it("stores and reads new emails once across two runs", async () => {
		mails = [
			{
				id: "S-1",
				files: [
					{ id: "a1", name: "receipt.pdf", type: "application/pdf", text: "%PDF" },
					{ id: "a2", name: "logo.png", type: "image/png", text: "png" }
				]
			},
			{ id: "S-2", minute: 1 }
		];
		markdown = () => ({ format: "markdown", data: "Total $20.00" });

		expect(await syncOrders(deps)).toEqual({
			ok: true,
			message: "Found 2 new emails. Read 2 emails.",
			found: 2,
			read: 2,
			waiting: 0
		});
		const stored = await emails();
		expect(stored.map((e) => [e.gmailId, e.status, e.fromAddress])).toEqual([
			["S-1", "Read", "orders@revrobotics.com"],
			["S-2", "Read", "orders@revrobotics.com"]
		]);
		const files = await attachments();
		expect(files).toHaveLength(2);
		expect(files.map((f) => f.r2Key)).toEqual(["orders/S-1/0", "orders/S-1/1"]);
		expect([...objects.keys()].sort()).toEqual(files.map((f) => f.r2Key).sort());
		// The PDF is read; the picture is only stored.
		expect(ai.toMarkdown).toHaveBeenCalledTimes(1);
		expect(asks[0].user).toContain("Total $20.00");
		expect(asks[0].user).not.toContain("logo.png");

		expect(await syncOrders(deps)).toEqual({
			ok: true,
			message: "No new emails.",
			found: 0,
			read: 0,
			waiting: 0
		});
		expect(await emails()).toHaveLength(2);
		expect(await orders()).toHaveLength(2);
		expect(ai.run).toHaveBeenCalledTimes(2);
	});

	it("takes the oldest 40 of a long list, reads oldest first, counts the rest as waiting", async () => {
		mails = Array.from({ length: 205 }, (_, n) => ({ id: `S-${n}`, minute: n }));
		expect(await syncOrders({ ...deps, maxRead: 3 })).toMatchObject({
			found: 40,
			read: 3,
			waiting: 202
		});
		expect((await emails()).map((e) => e.gmailId)).toEqual(
			Array.from({ length: 40 }, (_, n) => `S-${n}`)
		);
		expect(asks.map(bodyOf)).toEqual(["S-0", "S-1", "S-2"]);

		await syncOrders({ ...deps, maxRead: 0 });
		expect((await emails()).map((e) => e.gmailId)).toEqual(
			Array.from({ length: 80 }, (_, n) => `S-${n}`)
		);
	});

	it("still reads stored emails when Gmail needs to be connected again", async () => {
		await addEmail();
		tokenReply = () => json({ error: "invalid_grant" }, 400);
		const result = await syncOrders(deps);
		expect(result).toMatchObject({ ok: false, found: 0, read: 1, waiting: 0 });
		expect(result.message).toBe("Gmail needs to be connected again. Read 1 email.");
		expect(await lastChecked(db)).toBeNull();
		expect((await syncOrders(deps)).message).toBe("Gmail needs to be connected again.");
	});

	it("says when Gmail is not connected, or has no orders label", async () => {
		labels = [];
		expect((await syncOrders(deps)).message).toBe("Gmail has no label named orders.");
		await db.delete(table.kvStore);
		expect((await syncOrders(deps)).message).toBe("Gmail isn’t connected yet.");
	});

	it("records when Gmail was checked", async () => {
		expect(await lastChecked(db)).toBeNull();
		await syncOrders(deps);
		expect(await lastChecked(db)).toEqual(NOW);
	});

	it("skips a message it can't fetch, stores the others and tries again next time", async () => {
		mails = [{ id: "S-1" }, { id: "S-2", minute: 1 }];
		broken = ["/messages/S-1"];
		const first = await syncOrders(deps);
		expect(first).toMatchObject({ found: 1, read: 1, waiting: 1 });
		expect(first.message).toBe("Found 1 new email. Read 1 email. 1 email is still waiting.");
		broken = [];
		expect(await syncOrders(deps)).toMatchObject({ found: 1, read: 1, waiting: 0 });
		expect((await emails()).map((e) => e.gmailId)).toEqual(["S-1", "S-2"]);
	});

	it("takes messages that failed before last, so many of them can't block new ones", async () => {
		mails = Array.from({ length: 12 }, (_, n) => ({ id: `bad-${n}`, minute: n }));
		mails.push({ id: "S-1", minute: 20 });
		broken = ["/messages/bad-"];
		await syncOrders(deps);
		await syncOrders(deps);
		expect((await emails()).map((e) => [e.gmailId, e.status])).toEqual([["S-1", "Read"]]);
	});

	it("gives a message it can't parse to an admin after 5 tries", async () => {
		// "%" is not base64, so decoding the body throws.
		mails = [
			{ id: "bad", payload: { mimeType: "text/plain", body: { data: "%%%" } } },
			{ id: "S-1", minute: 1 }
		];
		expect(await syncOrders(deps)).toMatchObject({ found: 1, read: 1, waiting: 1 });
		for (let n = 0; n < 4; n++) expect((await syncOrders(deps)).found).toBe(0);
		expect(await syncOrders(deps)).toMatchObject({ found: 1, waiting: 0 });
		const bad = (await emails()).find((e) => e.gmailId === "bad")!;
		expect(bad.status).toBe("Couldn’t read");
		expect(bad.reason).toContain("Find it in Gmail");
	});

	const withPdf = (id: string): Mail => ({
		id,
		files: [{ id: "a1", name: "r.pdf", type: "application/pdf", text: "%PDF" }]
	});

	it("tries the whole message again when an attachment can't be fetched", async () => {
		mails = [withPdf("S-1")];
		markdown = () => ({ format: "markdown", data: "Total $20.00" });
		broken = ["/attachments/"];
		expect(await syncOrders(deps)).toMatchObject({ found: 0, waiting: 1 });
		expect(await emails()).toHaveLength(0);
		broken = [];
		expect(await syncOrders(deps)).toMatchObject({ found: 1, read: 1, waiting: 0 });
		expect((await emails())[0].status).toBe("Read");
		expect(objects.size).toBe(1);
	});

	it("stores the email without its PDF on the 5th try and holds it for review", async () => {
		mails = [withPdf("S-1")];
		bucket.put.mockImplementation(async () => {
			throw new Error("R2 down");
		});
		for (let n = 0; n < 4; n++) expect((await syncOrders(deps)).found).toBe(0);
		expect(await syncOrders(deps)).toMatchObject({ found: 1, read: 1 });
		const [email] = await emails();
		expect(email.status).toBe("Needs review");
		expect(email.result).toBe("The PDF wasn’t saved");
		expect(email.readings[0].orderNumber).toBe("S-1");
		expect(await orders()).toHaveLength(0);
		bucket.put.mockImplementation(async (key, bytes) => void objects.set(key, bytes));
	});

	it.each(["application/pdf", "image/png"])(
		"holds an email whose %s is too large",
		async (type) => {
			const size = 10 * 1024 * 1024 + 1;
			const mail = (id: string, data: string) => ({
				id,
				payload: {
					mimeType: "multipart/mixed",
					headers: [{ name: "From", value: "orders@revrobotics.com" }],
					parts: [
						{ mimeType: "text/plain", body: { data: b64(data) } },
						{ mimeType: type, filename: "big", body: { attachmentId: "big", size } }
					]
				}
			});
			mails = [mail("S-1", "S-1"), mail("S-2", " ")];
			await syncOrders(deps);
			const held = await emails();
			expect(held.find((e) => e.gmailId === "S-1")).toMatchObject({
				status: "Needs review",
				reason:
					"An attached file was too large for the app, so these details come without it. Check them against the file in Gmail.",
				result: "An attached file was too large",
				readings: [{ orderNumber: "S-1" }]
			});
			expect(held.find((e) => e.gmailId === "S-2")).toMatchObject({
				status: "Couldn’t read",
				reason:
					"The attached file is too large for the app (over 10 MB). Find the email in Gmail and enter the order by hand."
			});
			expect(await orders()).toEqual([]);
			expect(await attachments()).toMatchObject([{ filename: "big", size }, { filename: "big" }]);
			expect(bucket.put).not.toHaveBeenCalled();
			const id = held.find((e) => e.gmailId === "S-1")!.id;
			expect((await loadEmail(db, id))!.reason).toContain("too large");
		}
	);

	it("leaves nothing behind and tries again when the database refuses an email", async () => {
		mails = [withPdf("S-1")];
		const insert = db.insert.bind(db);
		let down = true;
		const flaky = new Proxy(db, {
			get: (target, name) =>
				name === "insert"
					? (into: never) => {
							if (down && (into as unknown) === table.orderEmails) throw new Error("D1 down");
							return insert(into);
						}
					: Reflect.get(target, name, target)
		});
		for (let n = 0; n < 7; n++) {
			expect(await syncOrders({ ...deps, db: flaky })).toMatchObject({ found: 0, waiting: 1 });
		}
		expect(await emails()).toHaveLength(0);
		expect(objects.size).toBe(1); // the same key each time
		down = false;
		expect(await syncOrders({ ...deps, db: flaky })).toMatchObject({ found: 1 });
		expect((await emails())[0].subject).toBe("Order S-1");
	});

	it("leaves one email when two runs overlap", async () => {
		mails = [{ id: "S-1", files: [{ id: "a", name: "a.png", type: "image/png", text: "x" }] }];
		const [a, b] = await Promise.all([syncOrders(deps), syncOrders(deps)]);
		expect(a.found + b.found).toBe(1);
		expect(await emails()).toHaveLength(1);
		expect(await orders()).toHaveLength(1);
		// The run that lost must not take away the files of the one that won.
		expect((await attachments()).map((f) => f.r2Key)).toEqual(["orders/S-1/0"]);
		expect([...objects.keys()]).toEqual(["orders/S-1/0"]);
	});

	it("fetches and converts a body Gmail left out of line", async () => {
		mails = [
			{
				id: "S-9",
				payload: { mimeType: "text/html", headers: [], body: { attachmentId: "big", size: 9 } },
				files: [{ id: "big", name: "", type: "", text: "<p>S-9</p><p>Thanks &amp; bye</p>" }]
			}
		];
		await syncOrders(deps);
		expect((await emails())[0].bodyText).toBe("S-9\nThanks & bye");
	});

	it("keeps going after an email the AI can't be reached for", async () => {
		mails = [{ id: "S-1" }, { id: "S-2", minute: 1 }];
		reply = (ask) => {
			if (bodyOf(ask) === "S-1") throw new Error("network secret-body");
			return [answer("S-2")];
		};
		expect(await syncOrders(deps)).toMatchObject({ ok: true, read: 1, waiting: 1 });
		expect((await emails()).map((e) => e.status)).toEqual(["New", "Read"]);
		expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret-body");
	});

	it("stores but uses up no attempts while the AI is not set up", async () => {
		mails = [{ id: "S-1" }];
		const result = await syncOrders({ ...deps, env: { ...deps.env, AI: undefined } });
		expect(result).toMatchObject({ ok: false, found: 1, read: 0, waiting: 1 });
		expect(result.message).toContain("The AI that reads emails isn’t set up.");
		expect((await emails())[0].attempts).toBe(0);
	});

	it.each(["run", "toMarkdown"] as const)(
		"stops reading when the AI's limit is used up (%s), using up no attempts",
		async (method) => {
			const first = await addEmail({ attempts: 4 });
			if (method === "toMarkdown") await addPdf(first.id);
			await addEmail({ attempts: 4 });
			const limit = () => {
				throw new Error("4006: you have used up your daily free allocation");
			};
			if (method === "run") reply = limit;
			else markdown = limit;
			const result = await syncOrders(deps);
			expect(result).toMatchObject({ ok: false, read: 0, waiting: 2 });
			expect(result.message).toBe(
				"The AI has reached its usage limit. The app will read the rest later. 2 emails are still waiting."
			);
			expect((await emails()).map((e) => [e.status, e.attempts, e.claimedAt])).toEqual([
				["New", 4, null],
				["New", 4, null]
			]);
			expect(ai[method]).toHaveBeenCalledTimes(method === "run" ? 2 : 1); // one email
		}
	);

	it("says so when no email could be read, after trying each", async () => {
		await addEmail();
		await addEmail();
		reply = () => {
			throw new Error("network");
		};
		const result = await syncOrders(deps);
		expect(result).toMatchObject({ ok: false, read: 0, waiting: 2 });
		expect(result.message).toContain("The AI couldn’t read any emails this time.");
		expect((await emails()).map((e) => e.attempts)).toEqual([1, 1]);
	});

	it("reads emails with fewer attempts first", async () => {
		await addEmail({ bodyText: "S-1", attempts: 2, receivedAt: new Date(NOW.getTime() - 5000) });
		await addEmail({ bodyText: "S-2" });
		await syncOrders(deps);
		expect(asks.map(bodyOf)).toEqual(["S-2", "S-1"]);
	});

	it("stops starting emails after a few minutes and still registers parcels", async () => {
		await addEmail({ bodyText: "S-1" });
		await addEmail({ bodyText: "S-2" });
		reply = (ask) => {
			clock = new Date(clock.getTime() + 5 * 60_000);
			return [answer(bodyOf(ask), { parcels: [{ carrier: "UPS", tracking_number: "1Z999" }] })];
		};
		const env = { ...deps.env, EASYPOST_API_KEY: "k" };
		expect(await syncOrders({ ...deps, env })).toMatchObject({ read: 1, waiting: 1 });
		expect(trackerCalls).toEqual(["1Z999"]);
	});

	it("registers parcels when EasyPost is set up, and is quiet when it isn't", async () => {
		mails = [{ id: "S-1" }];
		reply = () => [
			answer("S-1", { parcels: [{ carrier: "UPS", tracking_number: "1Z999AA10123456784" }] })
		];
		expect(await syncOrders(deps)).toMatchObject({
			ok: true,
			message: "Found 1 new email. Read 1 email."
		});
		expect(trackerCalls).toEqual([]);
		await syncOrders({ ...deps, env: { ...deps.env, EASYPOST_API_KEY: "k" } });
		expect(trackerCalls).toEqual(["1Z999AA10123456784"]);
		expect((await db.select().from(table.orderParcels))[0].status).toBe("in_transit");
	});
});

describe("processEmail", () => {
	it("reads an email once when two runs overlap", async () => {
		const { id } = await addEmail();
		const statuses = await Promise.all([processEmail(deps, id), processEmail(deps, id)]);
		expect(statuses).toEqual(["Read", null]);
		expect(ai.run).toHaveBeenCalledTimes(1);
		expect(await orders()).toHaveLength(1);
		const email = await reload(id);
		expect(email).toMatchObject({ status: "Read", claimedAt: null, version: 2, attempts: 1 });
		expect(email.result).toBe("New order S-1: 1 item, $20.00");
		expect(email.readings[0].orderNumber).toBe("S-1");
		expect(email.aiReadings).toEqual(email.readings);
		const corrected = [{ ...email.readings[0], orderNumber: "S-9" }];
		await saveReview(db, { emailId: id, version: 2, admin: "Sam", readings: corrected });
		expect((await reload(id)).readings[0].orderNumber).toBe("S-9");
		expect((await reload(id)).aiReadings).toEqual(email.readings);
		expect(email.vendorId).toBe((await orders())[0].vendorId);
		expect(await processEmail(deps, id)).toBeNull();
	});

	it("takes over a claim only after 10 minutes", async () => {
		const { id } = await addEmail({ claimedAt: new Date(NOW.getTime() - 9 * 60_000) });
		expect(await processEmail(deps, id)).toBeNull();
		clock = new Date(NOW.getTime() + 2 * 60_000);
		expect(await processEmail(deps, id)).toBe("Read");
	});

	it("leaves orders alone when its claim was taken over meanwhile", async () => {
		const { id } = await addEmail();
		ai.run.mockImplementationOnce(async () => {
			await db.update(table.orderEmails).set({ claimedAt: new Date(NOW.getTime() + 1) });
			return { response: { orders: [answer("S-1")] } };
		});
		expect(await processEmail(deps, id)).toBeNull();
		expect(await orders()).toHaveLength(0);
		expect(await reload(id)).toMatchObject({
			status: "New",
			claimedAt: new Date(NOW.getTime() + 1)
		});
	});

	it("retries a temporary failure and gives up on the 5th", async () => {
		const { id } = await addEmail();
		reply = () => {
			throw new Error("network");
		};
		for (let n = 1; n <= 4; n++) {
			expect(await processEmail(deps, id)).toBe("New");
			expect(await reload(id)).toMatchObject({ status: "New", attempts: n, claimedAt: null });
		}
		expect(await processEmail(deps, id)).toBe("Couldn’t read");
		expect((await reload(id)).reason).toContain("Enter the order by hand.");
	});

	it("gives up on an email whose 5 earlier runs were all cut off", async () => {
		const { id } = await addEmail({ attempts: 5, claimedAt: new Date(NOW.getTime() - 36e5) });
		expect(await processEmail(deps, id)).toBe("Couldn’t read");
		expect(ai.run).not.toHaveBeenCalled();
	});

	it("hands over a scanned PDF, and converts each PDF only once", async () => {
		const { id } = await addEmail({ bodyText: "" });
		await addPdf(id);
		expect(await processEmail(deps, id)).toBe("Couldn’t read");
		expect(ai.run).not.toHaveBeenCalled();
		expect(await reload(id)).toMatchObject({
			reason: "The attached PDF is a scan with no readable text. Enter the order from the picture.",
			result: "Scanned PDF, no text found"
		});
		expect((await attachments())[0].text).toBe("");
		await db.update(table.orderEmails).set({ status: "New" });
		expect(await processEmail(deps, id)).toBe("Couldn’t read");
		expect(ai.toMarkdown).toHaveBeenCalledTimes(1);
	});

	it("uses the body beside a scan when it holds an order, not when it doesn't", async () => {
		const useful = await addEmail();
		await addPdf(useful.id);
		expect(await processEmail(deps, useful.id)).toBe("Read");

		const note = await addEmail({ bodyText: "Receipt attached." });
		await addPdf(note.id);
		reply = () => [];
		expect(await processEmail(deps, note.id)).toBe("Couldn’t read");
		expect((await reload(note.id)).result).toBe("Scanned PDF, no text found");
	});

	it("doesn't call a failed conversion a scan: retries, then holds the body's order", async () => {
		const { id } = await addEmail();
		await addPdf(id);
		markdown = () => ({ format: "error", error: "broken file" });
		for (let n = 0; n < 4; n++) expect(await processEmail(deps, id)).toBe("New");
		expect(await processEmail(deps, id)).toBe("Needs review");
		expect(await reload(id)).toMatchObject({ result: "The PDF couldn’t be opened" });
		expect(await orders()).toHaveLength(0);
		expect((await attachments())[0].text).toBeNull();
	});

	it.each(["run", "toMarkdown"] as const)("gives up waiting when the AI hangs (%s)", async (m) => {
		const { id } = await addEmail();
		if (m === "toMarkdown") await addPdf(id);
		vi.useFakeTimers();
		try {
			ai[m].mockImplementation(() => new Promise<never>(() => {}));
			const done = processEmail(deps, id);
			await vi.advanceTimersByTimeAsync(5 * 60_000);
			expect(await done).toBe("New");
		} finally {
			vi.useRealTimers();
			ai.run.mockImplementation(realRun);
			ai.toMarkdown.mockImplementation(realMarkdown);
		}
	});

	it("doesn't call a missing file or an empty email a scan", async () => {
		const missing = await addEmail({ bodyText: "" });
		await addPdf(missing.id, false);
		expect(await processEmail(deps, missing.id)).toBe("Couldn’t read");
		expect((await reload(missing.id)).result).toBe("The PDF wasn’t saved");

		const empty = await addEmail({ bodyText: " " });
		expect(await processEmail(deps, empty.id)).toBe("Couldn’t read");
		expect((await reload(empty.id)).result).toBe("No text found");
	});

	it("retries later when a PDF could not be converted", async () => {
		const { id } = await addEmail();
		await addPdf(id);
		markdown = () => {
			throw new Error("down");
		};
		expect(await processEmail(deps, id)).toBe("New");
		expect((await attachments())[0].text).toBeNull();
		expect(ai.run).not.toHaveBeenCalled();
	});

	it("hands over an email the AI made no sense of", async () => {
		const { id } = await addEmail();
		reply = () => null;
		expect(await processEmail(deps, id)).toBe("Couldn’t read");
		expect((await reload(id)).reason).toBe(
			"The app couldn’t make sense of this email. Enter the order by hand."
		);
	});

	it("keeps a doubtful email's readings and leaves orders untouched", async () => {
		await processEmail(deps, (await addEmail()).id);
		const before = await orders();
		const { id } = await addEmail();
		reply = () => [answer("S-1", { total: "$99.00" })];
		expect(await processEmail(deps, id)).toBe("Needs review");
		const email = await reload(id);
		expect(email.result).toBe("Total is off by $79.00");
		expect(email.readings[0].totalCents).toBe(9900);
		expect(email.vendorId).toBe(before[0].vendorId);
		expect(await orders()).toEqual(before);
	});

	it("holds an email for review when applying it reports a doubt", async () => {
		const { id } = await addEmail();
		const doubt = {
			status: "Needs review" as const,
			reason: "The order changed.",
			result: "Order S-1: quantity changed"
		};
		const held = { did: [], result: "", orderIds: [], doubt };
		vi.mocked(applyReadings).mockResolvedValueOnce(held);
		expect(await processEmail(deps, id)).toBe("Needs review");
		const email = await reload(id);
		expect(email).toMatchObject(doubt);
		expect(email.readings[0].orderNumber).toBe("S-1");
	});

	it("marks other emails as not an order", async () => {
		const { id } = await addEmail();
		reply = () => [];
		expect(await processEmail(deps, id)).toBe("Not an order");
		expect((await reload(id)).result).toBe("Nothing saved");
		expect(await orders()).toHaveLength(0);
	});

	it("uses a known sender's instructions, reading once", async () => {
		const vendor = await addVendor("REV Robotics", "revrobotics.com", "REV-NOTE");
		const { id } = await addEmail();
		await processEmail(deps, id);
		expect(asks).toHaveLength(1);
		expect(asks[0].system).toContain("REV-NOTE");
		expect((await reload(id)).vendorId).toBe(vendor.id);
	});

	it("uses the known vendor's name for its own sender, so one order stays one", async () => {
		const vendor = await addVendor("REV Robotics", "revrobotics.com", "");
		await processEmail(deps, (await addEmail()).id);
		for (const name of [
			"REV",
			"",
			"UPS",
			"Rev Robotics, LLC",
			"The REV Robotics Store",
			"REVrobotics.com"
		]) {
			reply = () => [answer("S-1", { vendor: name })];
			const { id } = await addEmail();
			expect(await processEmail(deps, id)).toBe("Read");
			expect((await reload(id)).readings[0].vendor).toBe("REV Robotics");
		}
		reply = () => [answer("S-1", { vendor: "REV" })];
		const { id } = await addEmail({
			fromAddress: "coach@team.org",
			bodyText: forward("orders@revrobotics.com")
		});
		expect(await processEmail(deps, id)).toBe("Read");
		expect(await orders()).toMatchObject([{ vendorId: vendor.id, orderNumber: "S-1" }]);
		expect(await db.select().from(table.orderVendors)).toHaveLength(1);
	});

	it("doesn't file a new vendor's order under the vendor that shares its sender", async () => {
		const fromAddress = "no-reply@shop-mailer.example";
		reply = () => [answer("S-1", { vendor: "Swyft" })];
		expect(await processEmail(deps, (await addEmail({ fromAddress })).id)).toBe("Read");
		const named = async (vendor: string, number: string) => {
			reply = () => [answer(number, { vendor })];
			const { id } = await addEmail({ fromAddress });
			expect(await processEmail(deps, id)).toBe("Needs review");
			return reload(id);
		};
		const held = await named("Thrifty Bot", "S-2");
		expect(held.reason).toBe(
			"This email comes from Swyft, but it names Thrifty Bot as the vendor. Check the vendor, then save. If emails from this sender are always Swyft orders, an admin can turn that on for Swyft under Vendors."
		);
		expect(await orders()).toHaveLength(1);

		const { id, version, readings } = held;
		expect(await saveReview(db, { emailId: id, version, admin: "Jo", readings })).toMatchObject({
			ok: true
		});
		const vendors = await db.select().from(table.orderVendors);
		expect(vendors.map((v) => [v.name, v.emailSources])).toEqual([
			["Swyft", "shop-mailer.example"],
			["Thrifty Bot", ""]
		]);
		const saved = await reload(id);
		expect(saved).toMatchObject({ vendorId: vendors[1].id, readings: [{ vendor: "Thrifty Bot" }] });
		expect((await orders()).map((o) => o.vendorId).sort()).toEqual(vendors.map((v) => v.id).sort());
		// Beginning alike is not enough, and neither is being known by now.
		await named("Swyft Bearings", "S-3");
		await named("Thrifty Bot", "S-4");
	});

	it("holds an email that names another known vendor than its sender", async () => {
		const rev = await addVendor("REV Robotics", "revrobotics.com", "");
		await addVendor("AndyMark", "andymark.com", "AM-NOTE");
		reply = () => [answer("S-1", { vendor: "AndyMark, Inc." })];
		const { id } = await addEmail();
		expect(await processEmail(deps, id)).toBe("Needs review");
		expect(await reload(id)).toMatchObject({
			reason:
				"This email comes from REV Robotics, but it names AndyMark as the vendor. Check the vendor, then save. If emails from this sender are always REV Robotics orders, an admin can turn that on for REV Robotics under Vendors.",
			result: "Vendor not clear",
			vendorId: rev.id,
			readings: [{ vendor: "AndyMark, Inc." }]
		});
		expect(asks).toHaveLength(1);
		expect(await orders()).toEqual([]);
		expect((await loadEmail(db, id))!.reason).toContain("it names AndyMark as the vendor");
	});

	it("uses the sender's vendor whatever the email names when an admin said so", async () => {
		const rev = await addVendor("REV Robotics", "revrobotics.com", "");
		await addVendor("AndyMark", "andymark.com", "");
		reply = () => [answer("S-1", { vendor: "AndyMark" }), answer("S-2", { vendor: "Someone" })];
		const { id } = await addEmail();
		expect(await processEmail(deps, id)).toBe("Needs review");

		const saved = { id: rev.id, emailSources: "revrobotics.com", instructions: "", by: "Jo" };
		expect(await saveVendor(db, { ...saved, senderDecides: true })).toMatchObject({ waiting: 1 });
		expect(await processEmail(deps, id)).toBe("Read");
		expect((await reload(id)).readings.map((r) => r.vendor)).toEqual([rev.name, rev.name]);

		const forwarded = await addEmail({
			fromAddress: "coach@team.org",
			bodyText: forward("orders@mail.revrobotics.com")
		});
		reply = () => [answer("S-3", { vendor: "AndyMark" })];
		expect(await processEmail(deps, forwarded.id)).toBe("Read");
		expect((await orders()).map((o) => o.vendorId)).toEqual([rev.id, rev.id, rev.id]);
	});

	const forward = (from: string) =>
		`S-1\n---------- Forwarded message ---------\nFrom: ${from}\nSubject: Order`;

	it("uses the forwarded sender's instructions on the first read", async () => {
		await addVendor("REV Robotics", "revrobotics.com", "REV-NOTE");
		const { id } = await addEmail({
			fromAddress: "coach@team.org",
			bodyText: forward("REV <orders@revrobotics.com>")
		});
		await processEmail(deps, id);
		expect(asks).toHaveLength(1);
		expect(asks[0].system).toContain("REV-NOTE");
	});

	it("reads once more when only the first reading tells the vendor", async () => {
		const vendor = await addVendor("REV Robotics", "", "REV-NOTE");
		const { id } = await addEmail({ fromAddress: "coach@team.org" });
		expect(await processEmail(deps, id)).toBe("Read");
		expect(asks.map((a) => a.system.includes("REV-NOTE"))).toEqual([false, true]);
		expect((await reload(id)).vendorId).toBe(vendor.id);
	});

	it("keeps the first reading when the second can't be used", async () => {
		await addVendor("REV Robotics", "", "REV-NOTE");
		const { id } = await addEmail({ fromAddress: "coach@team.org" });
		reply = (ask) => (ask.system.includes("REV-NOTE") ? null : [answer("S-1")]);
		expect(await processEmail(deps, id)).toBe("Read");
		expect(await orders()).toHaveLength(1);
	});

	it("never learns the team's own domain as a vendor's source", async () => {
		const sources = async () =>
			(await db.select().from(table.orderVendors)).map((v) => [v.name, v.emailSources]);
		await processEmail(deps, (await addEmail({ fromAddress: "coach@team.org" })).id);
		expect(await sources()).toEqual([["REV Robotics", ""]]);

		reply = () => [answer("S-2", { vendor: "AndyMark" })];
		const { id } = await addEmail({
			fromAddress: "coach@team.org",
			bodyText: forward("sales@andymark.com")
		});
		await processEmail(deps, id);
		expect(await sources()).toContainEqual(["AndyMark", "andymark.com"]);
	});
});

describe("rereadEmail", () => {
	const shipped = { items: [], total: "", parcels: [{ carrier: "UPS", tracking_number: "1Z9" }] };

	it("reads as the chosen type and stores nothing", async () => {
		await addVendor("REV Robotics", "revrobotics.com", "Kits count as one.");
		const { id } = await addEmail();
		await processEmail(deps, id);
		const before = [await reload(id), await orders()];
		asks = [];
		// The model sticks to its first idea; the admin's choice wins.
		reply = () => [answer("S-1", { vendor: "", ...shipped })];

		expect(await rereadEmail(deps, id, "shipping")).toMatchObject({
			ok: true,
			readings: [
				{
					type: "shipping",
					vendor: "REV Robotics",
					orderNumber: "S-1",
					parcels: [{ trackingNumber: "1Z9" }]
				}
			],
			note: ""
		});
		expect(asks).toHaveLength(1);
		expect(asks[0].system).toContain('use kind "shipping" for every entry');
		expect(asks[0].system).toContain("Kits count as one.");
		expect([await reload(id), await orders()]).toEqual(before);
	});

	it("lets a save undo what the wrong reading did", async () => {
		const { id } = await addEmail();
		// The web reference taken for the order number of a shipping update.
		reply = () => [answer("W-9", { kind: "shipping", ...shipped })];
		await processEmail(deps, id);
		expect(await orders()).toMatchObject([{ orderNumber: "W-9" }]);
		reply = () => [answer("S-1")];
		const again = await rereadEmail(deps, id, "order");
		if (!again.ok) throw new Error(again.message);
		const { version } = await reload(id);
		const request = { emailId: id, version, admin: "Ada", readings: again.readings };
		expect(await saveReview(db, request)).toMatchObject({ ok: true, status: "Corrected" });
		expect(await orders()).toMatchObject([{ orderNumber: "S-1", totalCents: 2000 }]);
	});

	it("says when a file was left out", async () => {
		const { id } = await addEmail();
		await addPdf(id, false);
		expect(await rereadEmail(deps, id, "order")).toMatchObject({
			ok: true,
			note: expect.stringContaining("The attached PDF couldn’t be read")
		});
	});

	it("says why it can't, without changing the email", async () => {
		const { id } = await addEmail();
		const before = await reload(id);
		const read = () => rereadEmail(deps, id, "order");
		reply = () => [];
		expect(await read()).toMatchObject({
			ok: false,
			status: 422,
			message: "The app found no order details in this email. Enter them by hand."
		});
		reply = () => null;
		expect(await read()).toMatchObject({ ok: false, status: 422 });
		reply = () => {
			throw new Error("3036: daily allocation used");
		};
		expect(await read()).toMatchObject({
			ok: false,
			status: 503,
			message: "The AI has reached its usage limit. Try again later."
		});
		reply = () => {
			throw new Error("network");
		};
		expect(await read()).toMatchObject({ ok: false, status: 503 });
		expect(await rereadEmail(deps, "no", "order")).toMatchObject({ ok: false, status: 404 });
		deps.env.AI = undefined;
		expect(await read()).toMatchObject({ ok: false, status: 503 });
		expect(await reload(id)).toEqual(before);
	});
});
