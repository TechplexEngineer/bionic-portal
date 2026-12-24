import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { blankDraft, type Draft } from "$lib/orders/review";
import { addUser, createTestDb } from "$lib/server/orders/testDb";
import { load as loadList } from "./+page.server";
import { actions, load } from "./[id]/+page.server";
import { GET } from "./[id]/attachments/[attachmentId]/+server";

const AT = new Date("2026-12-18T15:00:00Z");
let db: DbInstance;
let files: Record<string, string>;
const bucket = {
	head: async (key: string) => (key in files ? {} : null),
	get: async (key: string) =>
		key in files ? { body: new Response(files[key]).body, size: files[key].length } : null
};

beforeEach(async () => {
	db = createTestDb();
	files = { "k-pdf": "%PDF-1.4" };
	for (const [id, status] of [
		["e1", "Needs review"],
		["e2", "Read"]
	]) {
		await db.insert(table.orderEmails).values({
			id,
			gmailId: `g/${id}?x`,
			fromAddress: "a@example.com",
			subject: "Receipt",
			receivedAt: AT,
			bodyText: "<script>alert(1)</script>",
			status,
			reason: status === "Read" ? "" : "The total is off. Check the quantities.",
			createdAt: AT
		});
	}
	const file = (id: string, contentType: string, r2Key: string, filename = `${id}.pdf`) => ({
		id,
		emailId: "e1",
		filename,
		contentType,
		size: 8,
		r2Key
	});
	await db
		.insert(table.orderEmailAttachments)
		.values([
			file("pdf", "application/pdf", "k-pdf", 'Reçu "1"\r\n.pdf'),
			file("gone", "application/pdf", "k-gone"),
			file("html", "text/html", "k-pdf", "x.html")
		]);
});

const draft = (over: Partial<Draft> = {}): Draft => ({
	...blankDraft(),
	vendor: "AndyMark",
	orderNumber: "S-1",
	items: [{ name: "Belt", sku: "", qty: "2", each: "5.00", flag: "" }],
	total: "10.00",
	...over
});
const event = (
	role: string | null,
	{
		id = "e1",
		attachmentId = "",
		body = {},
		path = "/orders/emails"
	}: {
		id?: string;
		attachmentId?: string;
		body?: Record<string, string>;
		path?: string;
	} = {}
) => {
	const form = new FormData();
	const given = { version: "1", confirmed: "[]", readings: JSON.stringify([draft()]), ...body };
	for (const [k, v] of Object.entries(given)) form.set(k, v);
	return {
		locals: { db, user: role ? addUser(db, role) : null },
		params: { id, attachmentId },
		url: new URL(`http://localhost${path}`),
		request: new Request("http://localhost/", { method: "POST", body: form }),
		platform: { env: { FORMS_BUCKET: bucket } }
	} as never;
};
const email = async () =>
	(await db.select().from(table.orderEmails).where(eq(table.orderEmails.id, "e1")))[0];

describe("access", () => {
	const reads: [string, (e: never) => unknown][] = [
		["list", (e) => loadList(e)],
		["email", (e) => load(e)],
		["attachment", (e) => GET(e)]
	];
	const writes: [string, (e: never) => unknown][] = [
		["save", (e) => actions.save(e)],
		["update", (e) => actions.update(e)],
		["keep", (e) => actions.keep(e)],
		["reread", (e) => actions.reread(e)]
	];
	it.each([...reads, ...writes])("refuses parents and signed-out visitors: %s", async (_, call) => {
		const run = async (role: string | null) => call(event(role, { attachmentId: "pdf" }));
		await expect(run("parent")).rejects.toMatchObject({ status: 403 });
		await expect(run(null)).rejects.toMatchObject({ status: 401 });
	});
	it.each(writes)("lets only admins %s", async (_, call) => {
		const before = await email();
		for (const role of ["user", "mentor"]) {
			await expect((async () => call(event(role)))()).rejects.toMatchObject({ status: 403 });
		}
		expect(await email()).toEqual(before);
		expect(await db.select().from(table.orders)).toEqual([]);
	});
});

describe("the list", () => {
	it("tells admins about Gmail, and nobody else", async () => {
		const get = (role: string, query = "") =>
			loadList(event(role, { path: `/orders/emails${query}` }));
		expect(await get("admin")).toMatchObject({ gmail: { connection: null }, notice: null });
		await db.insert(table.kvStore).values({
			key: "orders:gmail",
			value: JSON.stringify({
				sealedRefreshToken: "secret",
				email: "orders@example.com",
				needsReconnect: true
			})
		});
		const list = await get("admin", "?gmail=connected");
		expect(list).toMatchObject({
			gmail: { connection: { email: "orders@example.com", needsReconnect: true } },
			notice: { ok: true, text: "Gmail is connected." }
		});
		expect(JSON.stringify(list)).not.toContain("secret");
		expect(await get("admin", "?gmail=failed")).toMatchObject({ notice: { ok: false } });
		expect(await get("admin", "?gmail=setup")).toMatchObject({ notice: { ok: false } });
		expect(await get("admin", "?gmail=toString")).toMatchObject({ notice: null });
		expect(await get("user", "?gmail=connected")).toMatchObject({ gmail: null, notice: null });
	});
});

describe("emails of one status", () => {
	it("finds them past the newest 100, and ignores a status that can't be filtered by", async () => {
		const add = (id: string, status: string, receivedAt: Date) =>
			db.insert(table.orderEmails).values({
				id,
				gmailId: id,
				fromAddress: "a@example.com",
				subject: "Receipt",
				receivedAt,
				bodyText: "",
				status,
				createdAt: AT
			});
		await add("fixed", "Corrected", new Date("2025-01-01T15:00:00Z"));
		await add("junk", "Not an order", AT);
		for (let n = 0; n < 100; n++) await add(`r${n}`, "Read", AT);
		const get = async (query: string) =>
			(await loadList(event("user", { path: `/orders/emails${query}` }))) as {
				status: string | null;
				toReview: { id: string }[];
				done: { id: string }[];
				hasOlder: boolean;
			};
		expect((await get("")).done.map((e) => e.id)).not.toContain("fixed");
		expect(await get("?status=Corrected")).toMatchObject({
			status: "Corrected",
			toReview: [],
			unread: [],
			done: [{ id: "fixed" }],
			hasOlder: false
		});
		expect((await get("?status=Not+an+order")).done.map((e) => e.id)).toEqual(["junk"]);
		const read = await get("?status=Read");
		expect(read.done).toHaveLength(100);
		expect(read.hasOlder).toBe(true);
		expect((await get("?status=Read&older=1")).done).toHaveLength(101);
		expect(await get("?status=toString")).toMatchObject({
			status: null,
			toReview: [{ id: "e1" }]
		});
	});
});

describe("one vendor's emails", () => {
	it("lists only that vendor's, for everyone who may see orders", async () => {
		await db
			.insert(table.orderVendors)
			.values({ id: "am", name: "AndyMark", nameKey: "andymark", createdAt: AT });
		await db
			.update(table.orderEmails)
			.set({ vendorId: "am" })
			.where(eq(table.orderEmails.id, "e2"));
		const get = (query: string) =>
			loadList(event("user", { path: `/orders/emails${query}` })) as Promise<object>;
		expect(await get("?vendor=am")).toMatchObject({
			vendor: { id: "am", name: "AndyMark" },
			toReview: [],
			done: [{ id: "e2" }]
		});
		expect(await get("")).toMatchObject({ vendor: null, toReview: [{ id: "e1" }] });
		await expect(get("?vendor=gone")).rejects.toMatchObject({ status: 404 });
	});
});

describe("one email", () => {
	it("gives others the email without Gmail links, and says who will look", async () => {
		const admin = (await load(event("admin"))) as { email: object };
		expect(admin.email).toMatchObject({
			body: "<script>alert(1)</script>",
			reason: "The total is off. Check the quantities.",
			gmailUrl: "https://mail.google.com/mail/u/0/#all/g%2Fe1%3Fx",
			files: [
				{ id: "pdf", isPdf: true, missing: false },
				{ id: "gone", missing: true },
				{ id: "html" }
			]
		});
		const other = (await load(event("user"))) as { email: object };
		expect(other.email).toMatchObject({
			reason: "The total is off. An admin needs to check it.",
			gmailUrl: null
		});
		expect(JSON.stringify(other)).not.toContain("g/e1");
		await expect((async () => load(event("user", { id: "no" })))()).rejects.toMatchObject({
			status: 404
		});
	});

	it("counts a file as missing when the file store can't be asked", async () => {
		const head = vi.spyOn(bucket, "head").mockRejectedValue(new Error("R2 down"));
		const { email: shown } = (await load(event("user"))) as { email: { files: object[] } };
		expect(shown.files).toMatchObject([{ missing: true }, { missing: true }, { missing: true }]);
		head.mockRestore();
	});

	it("saves under the admin's name and goes back to the list", async () => {
		const given = event("admin") as { locals: App.Locals };
		const name = given.locals.user!.username.split("@")[0];
		await expect(actions.save(given as never)).rejects.toMatchObject({
			status: 303,
			location: "/orders/emails?saved=e1"
		});
		expect(await email()).toMatchObject({ status: "Corrected", reviewedBy: name });
		expect(await loadList(event("admin", { path: "/orders/emails?saved=e1" }))).toMatchObject({
			notice: { ok: true, text: "Saved “Receipt”." }
		});
	});

	it("answers a stale version, bad input and a failure without saving", async () => {
		const save = (body: Record<string, string>) => actions.save(event("admin", { body }));
		expect(await save({ version: "9" })).toMatchObject({
			status: 409,
			data: { message: "Someone else just changed this email. Reload to see it." }
		});
		expect(await save({ version: "x" })).toMatchObject({ status: 400 });
		expect(await save({ readings: JSON.stringify([draft({ total: "ten" })]) })).toMatchObject({
			status: 400,
			data: { message: "The receipt total must be an amount like 14.50." }
		});

		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		(db as unknown as { $client: { exec(sql: string): void } }).$client.exec(
			"CREATE TRIGGER broken BEFORE INSERT ON orders BEGIN SELECT RAISE(ABORT, 'S-1 down'); END"
		);
		expect(await save({})).toMatchObject({
			status: 500,
			data: { message: "Couldn’t save this. Try again." }
		});
		expect(JSON.stringify(log.mock.calls)).not.toContain("S-1");
		log.mockRestore();
		expect(await email()).toMatchObject({ status: "Needs review", version: 1, claimedAt: null });
	});
});

describe("reading again as another type", () => {
	const reread = (body: Record<string, string>, orders?: object[]) => {
		const given = event("admin", { body }) as { platform: { env: object } };
		const run = async () => ({ response: { orders } });
		if (orders) Object.assign(given.platform.env, { AI: { run, toMarkdown: vi.fn() } });
		return actions.reread(given as never);
	};

	it("gives the form new details and leaves the email alone", async () => {
		await db.delete(table.orderEmailAttachments);
		const before = await email();
		const found = { kind: "order", vendor: "AndyMark", order_number: "S-7" };
		expect(await reread({ type: "shipping" }, [found])).toMatchObject({
			drafts: [{ type: "shipping", vendor: "AndyMark", orderNumber: "S-7" }],
			note: ""
		});
		expect(await email()).toEqual(before);
	});

	it("refuses an unknown type, and says when the AI is not set up", async () => {
		for (const type of ["none", "x", ""]) {
			expect(await reread({ type }, [])).toMatchObject({ status: 400 });
		}
		expect(await reread({ type: "order" })).toMatchObject({
			status: 503,
			data: { message: "The AI that reads emails isn’t set up." }
		});
	});
});

describe("attachments", () => {
	it("shows a PDF in the page with safe headers", async () => {
		const res = await GET(event("user", { attachmentId: "pdf" }));
		expect(await res.text()).toBe("%PDF-1.4");
		expect(Object.fromEntries(res.headers)).toMatchObject({
			"content-type": "application/pdf",
			"content-disposition": `inline; filename="Re_u _1_.pdf"; filename*=UTF-8''Re%C3%A7u%20%221%22.pdf`,
			"x-content-type-options": "nosniff",
			"cache-control": "private, no-store"
		});
	});

	it("never shows another type in the page", async () => {
		const res = await GET(event("user", { attachmentId: "html" }));
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
	});

	it("has nothing for another email's file, or one that was not saved", async () => {
		for (const given of [
			{ id: "e2", attachmentId: "pdf" },
			{ attachmentId: "gone" },
			{ attachmentId: "no" }
		]) {
			await expect((async () => GET(event("admin", given)))()).rejects.toMatchObject({
				status: 404
			});
		}
	});
});
