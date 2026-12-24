import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { createTestDb } from "$lib/server/communication/testDb";
import { GET, HEAD } from "../../../o/[token].gif/+server";
import { actions as userActions } from "../users/+page.server";
import { actions, load } from "./+page.server";
import { load as loadLog } from "./sent/+page.server";
import { load as loadDetail } from "./sent/[id]/+page.server";

const ID = "11111111-1111-4111-8111-111111111111";
const admin = { id: "admin", username: "admin@example.org", role: "admin", canEmailParents: false };
const mentor = { id: "mentor", username: "mentor@example.org", role: "mentor" };

let db: DbInstance;
let brevo: ReturnType<typeof vi.fn>;

beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	brevo = vi.fn(async () => Response.json({ messageIds: [] }, { status: 201 }));
	vi.stubGlobal("fetch", brevo);
	db = createTestDb();
	const account = (id: string, role: string) => ({
		id,
		role,
		username: `${id}@example.org`,
		passwordHash: "x"
	});
	await db
		.insert(table.user)
		.values([account("admin", "admin"), account("mentor", "mentor"), account("linked", "parent")]);
	const student = (
		name: string,
		parentEmails: string | null,
		parentNames: string | null = null
	) => ({
		userid: `${name.toLowerCase()}@example.org`,
		firstName: name,
		lastName: "Student",
		parentEmails,
		parentNames,
		hidden: name === "Hidden"
	});
	await db
		.insert(table.students)
		.values([
			student("Ann", "One@Example.org, two@example.org", "Pat One, Sam Two"),
			student("Ben", "one@example.org"),
			student("Cat", null),
			student("Dan", "not-an-email"),
			student("Hidden", "hidden@example.org")
		]);
	await db.insert(table.parentStudentLinks).values({
		parentId: "linked",
		studentId: "cat@example.org"
	});
	await db
		.insert(table.parentProfiles)
		.values({ userId: "linked", firstName: "Lee", lastName: "Linked", email: "" });
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function event(user: object | null, fields: [string, string][] = [], apiKey = "key") {
	const body = new FormData();
	for (const [name, value] of fields) body.append(name, value);
	return {
		locals: { db, user },
		platform: { env: { BREVO_API_KEY: apiKey } },
		request: new Request("https://portal.example/admin/communication", { method: "POST", body }),
		url: new URL("https://portal.example/admin/communication"),
		params: { id: ID }
	} as never;
}

const fields = (...more: [string, string][]): [string, string][] => [
	["messageId", ID],
	["subject", "Kickoff"],
	["body", "<p>Hello {{params.token}}<script>x</script></p>"],
	["parent", "one@example.org"],
	["additional", "Gran@Example.org"],
	...more
];

const send = (user: object | null = admin, values = fields(), apiKey?: string) =>
	actions.send(event(user, values, apiKey));
const sentBody = (call = 0) => JSON.parse(brevo.mock.calls[call][1].body);
const redirected = { status: 303, location: `/admin/communication/sent/${ID}` };

describe("who can use Communication", () => {
	it.each([
		["a mentor without access", { ...mentor, canEmailParents: false }, 403],
		["a parent", { id: "linked", username: "p@example.org", role: "parent" }, 403],
		["a signed-out visitor", null, 401]
	])("refuses %s everywhere", async (_, user, status) => {
		for (const attempt of [
			() => load(event(user)),
			() => loadLog(event(user)),
			() => loadDetail(event(user)),
			() => send(user),
			() => actions.test(event(user, fields()))
		]) {
			await expect(Promise.resolve().then(attempt)).rejects.toMatchObject({ status });
		}
		expect(brevo).not.toHaveBeenCalled();
	});

	it("lets a mentor with access send, and records who sent it", async () => {
		await expect(send({ ...mentor, canEmailParents: true })).rejects.toMatchObject(redirected);
		const [saved] = await db.select().from(table.emailMessages);
		expect(saved).toMatchObject({ sentByEmail: "mentor@example.org", status: "sent" });
	});
});

describe("choosing recipients", () => {
	it("lists each address once, with linked parents, and names students it can't reach", async () => {
		const data = (await load(event(admin))) as Exclude<Awaited<ReturnType<typeof load>>, void>;
		expect(data.parents).toEqual([
			{ email: "linked@example.org", name: "Lee Linked", students: ["Cat Student"] },
			{ email: "one@example.org", name: "Pat One", students: ["Ann Student", "Ben Student"] },
			{ email: "two@example.org", name: "Sam Two", students: ["Ann Student"] }
		]);
		expect(data.unreachable).toEqual(["Dan Student"]);
	});

	it.each([
		["an unknown parent", [["parent", "stranger@example.org"]], 409],
		["a bad additional email", [["additional", "nope"]], 400]
	] as [string, [string, string][], number][])("refuses %s", async (_, more, status) => {
		await expect(send(admin, fields(...more))).resolves.toMatchObject({ status });
		expect(await db.select().from(table.emailMessages)).toEqual([]);
		expect(brevo).not.toHaveBeenCalled();
	});

	it.each([
		["subject", " ", "Enter a subject."],
		["body", "<p><br></p>", "Write a message."],
		["messageId", "x", "Reload the page and try again."]
	])("refuses an unusable %s", async (name, value, message) => {
		const values = fields().map(([key, old]): [string, string] => [
			key,
			key === name ? value : old
		]);
		await expect(send(admin, values)).resolves.toMatchObject({ status: 400, data: { message } });
		expect(brevo).not.toHaveBeenCalled();
	});

	it("refuses an empty recipient list", async () => {
		await expect(send(admin, fields().slice(0, 3))).resolves.toMatchObject({ status: 400 });
	});
});

describe("sending", () => {
	it("sends one batch with a separate copy and pixel for each person, and logs it", async () => {
		await expect(send(admin, fields(["additional", "one@example.org"]))).rejects.toMatchObject(
			redirected
		);
		expect(brevo).toHaveBeenCalledOnce();
		const body = sentBody();
		const saved = await db.select().from(table.emailRecipients);
		expect(saved).toHaveLength(2);
		expect(new Set(saved.map((row) => row.openToken)).size).toBe(2);
		expect(body.sender.email).toBe("blake@team4909.org");
		expect(body.to).toBeUndefined();
		expect(body.messageVersions).toEqual(
			saved.map((row) => ({
				to: [{ email: row.email, ...(row.name ? { name: row.name } : {}) }],
				params: { token: row.openToken }
			}))
		);
		expect(body.htmlContent).toContain('src="https://portal.example/o/{{params.token}}.gif"');
		// Only the pixel is a placeholder; braces that were typed stay as text.
		expect(body.htmlContent.match(/\{\{/g)).toHaveLength(1);
		expect(body.htmlContent).not.toContain("script");

		const [message] = await db.select().from(table.emailMessages);
		expect(message).toMatchObject({ status: "sent", subject: "Kickoff", error: null });
		expect(message.sentAt).toBeInstanceOf(Date);
		expect(message.bodyHtml).not.toContain("<img");
	});

	it("doesn't send again when the same page is submitted twice", async () => {
		await expect(send()).rejects.toMatchObject(redirected);
		await expect(send()).rejects.toMatchObject(redirected);
		expect(brevo).toHaveBeenCalledOnce();
		expect(await db.select().from(table.emailMessages)).toHaveLength(1);
	});

	it("saves more recipients than fit in one D1 statement", async () => {
		const many = Array.from({ length: 95 }, (_, n) => `p${n}@example.org`).join(",");
		await expect(send(admin, fields(["additional", many]))).rejects.toMatchObject(redirected);
		expect(await db.select().from(table.emailRecipients)).toHaveLength(97);
	});

	it("says nobody was emailed when Brevo refuses", async () => {
		brevo.mockResolvedValue(new Response("private", { status: 400 }));
		await expect(send()).resolves.toMatchObject({
			status: 502,
			data: { message: expect.stringContaining("nobody was emailed") }
		});
		const [message] = await db.select().from(table.emailMessages);
		expect(message).toMatchObject({ status: "failed", sentAt: null });
	});

	it.each([
		["a timeout", () => Promise.reject(new DOMException("slow", "TimeoutError"))],
		["a server error", async () => new Response("", { status: 503 })]
	])("warns that some may have gone out after %s", async (_, answer) => {
		brevo.mockImplementation(answer);
		await expect(send()).resolves.toMatchObject({
			status: 502,
			data: { message: expect.stringContaining("may have gone out") }
		});
	});

	it("saves nothing when email isn't set up", async () => {
		await expect(send(admin, fields(), "")).resolves.toMatchObject({ status: 503 });
		expect(await db.select().from(table.emailMessages)).toEqual([]);
	});

	it("sends a test only to the sender, without logging or tracking it", async () => {
		await expect(actions.test(event(admin, fields()))).resolves.toEqual({
			testSentTo: "admin@example.org"
		});
		expect(sentBody()).toMatchObject({
			to: [{ email: "admin@example.org" }],
			subject: "[Test] Kickoff"
		});
		expect(sentBody().htmlContent).not.toContain("<img");
		expect(await db.select().from(table.emailMessages)).toEqual([]);
	});
});

describe("tracking opens", () => {
	const open = (token: string, handler = GET, database = db) =>
		handler({ params: { token }, locals: { db: database } } as never) as Promise<Response>;

	it("records the first and last open and shows them in the log", async () => {
		await expect(send()).rejects.toMatchObject(redirected);
		const [recipient] = await db.select().from(table.emailRecipients);
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(1_000_000);
			const response = await open(recipient.openToken);
			expect(response.headers.get("content-type")).toBe("image/gif");
			expect(response.headers.get("cache-control")).toContain("no-store");
			expect((await response.bytes()).length).toBe(42);
			vi.setSystemTime(2_000_000);
			await open(recipient.openToken);
			await open(recipient.openToken, HEAD);
		} finally {
			vi.useRealTimers();
		}

		const rows = await db.select().from(table.emailRecipients);
		expect(rows.find((row) => row.id === recipient.id)).toMatchObject({
			openCount: 2,
			firstOpenedAt: new Date(1_000_000),
			lastOpenedAt: new Date(2_000_000)
		});
		expect(await loadLog(event(admin))).toMatchObject({ messages: [{ recipients: 2, opened: 1 }] });
		const detail = await loadDetail(event(admin));
		expect(detail).toMatchObject({ recipients: [{ openCount: 2 }, { openCount: 0 }] });
		expect(JSON.stringify(detail)).not.toContain(recipient.openToken);
	});

	it("answers the same for an unknown token or a broken database", async () => {
		const unknown = await open("nope");
		const broken = await open("nope", GET, {} as DbInstance);
		expect(await broken.bytes()).toEqual(await unknown.bytes());
		expect(broken.status).toBe(200);
	});
});

it("keeps the log when the sender's account is deleted", async () => {
	await expect(send({ ...mentor, canEmailParents: true })).rejects.toMatchObject(redirected);
	await db.delete(table.user).where(eq(table.user.id, "mentor"));
	const [message] = await db.select().from(table.emailMessages);
	expect(message).toMatchObject({ sentByUserId: null, sentByEmail: "mentor@example.org" });
});

describe("the switch on the Users page", () => {
	const setAccess = (user: object, id: string, on: boolean) =>
		userActions.setEmailAccess(
			event(user, [["id", id], ...(on ? [["allowed", "on"] as [string, string]] : [])])
		);
	const access = async (id: string) =>
		(await db.select().from(table.user).where(eq(table.user.id, id)))[0].canEmailParents;

	it("is off until an admin turns it on, and can be turned off", async () => {
		expect(await access("mentor")).toBe(false);
		await expect(setAccess(admin, "mentor", true)).resolves.toEqual({ success: true });
		expect(await access("mentor")).toBe(true);
		await setAccess(admin, "mentor", false);
		expect(await access("mentor")).toBe(false);
	});

	it("can't be changed by a mentor or given to anyone else", async () => {
		await expect(
			setAccess({ ...mentor, canEmailParents: true }, "mentor", true)
		).resolves.toMatchObject({ status: 403 });
		await expect(setAccess(admin, "linked", true)).resolves.toMatchObject({ status: 409 });
		expect(await access("mentor")).toBe(false);
		expect(await access("linked")).toBe(false);
	});
});
