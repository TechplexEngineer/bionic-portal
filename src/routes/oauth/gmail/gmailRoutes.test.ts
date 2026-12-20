import { describe, expect, it, vi } from "vitest";
import { createTestDb } from "$lib/server/orders/testDb";
import { getConnection } from "$lib/server/orders/gmail";
import { GET as start } from "./+server";
import { GET as callback } from "./callback/+server";

const KEY = btoa(String.fromCharCode(...new Array(32).fill(3)));
const fullEnv = { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", ORDERS_TOKEN_KEY: KEY };
const admin = { id: "a", username: "a@x.org", role: "admin" };

function makeEvent(opts: {
	user?: unknown;
	env?: Record<string, string>;
	url?: string;
	cookie?: string;
	fetch?: typeof fetch;
	db?: ReturnType<typeof createTestDb>;
}) {
	const jar = new Map<string, { value: string; opts?: Record<string, unknown> }>();
	if (opts.cookie) jar.set("orders_gmail_state", { value: opts.cookie });
	const deleted: string[] = [];
	return {
		jar,
		deleted,
		event: {
			locals: { user: opts.user === undefined ? admin : opts.user, db: opts.db ?? createTestDb() },
			platform: { env: opts.env ?? fullEnv },
			url: new URL(opts.url ?? "https://portal.example.org/oauth/gmail"),
			cookies: {
				get: (n: string) => jar.get(n)?.value,
				set: (n: string, v: string, o: Record<string, unknown>) =>
					jar.set(n, { value: v, opts: o }),
				delete: (n: string) => {
					deleted.push(n);
					jar.delete(n);
				}
			},
			fetch: opts.fetch ?? (vi.fn(async () => new Response("{}", { status: 500 })) as never)
		} as never
	};
}

async function outcome(fn: () => unknown) {
	try {
		await fn();
	} catch (e) {
		return e as { status: number; location?: string; body?: unknown };
	}
	throw new Error("did not throw");
}

describe("GET /oauth/gmail", () => {
	it("sets a state cookie and redirects to Google", async () => {
		const { event, jar } = makeEvent({});
		const res = await outcome(() => start(event));
		expect(res.status).toBe(302);
		const state = jar.get("orders_gmail_state")!;
		expect(state.opts).toMatchObject({
			httpOnly: true,
			secure: true,
			sameSite: "lax",
			maxAge: 600
		});
		const target = new URL(res.location!);
		expect(target.origin).toBe("https://accounts.google.com");
		expect(target.searchParams.get("state")).toBe(state.value);
		expect(target.searchParams.get("redirect_uri")).toBe(
			"https://portal.example.org/oauth/gmail/callback"
		);
	});

	it("is not secure on localhost", async () => {
		const { event, jar } = makeEvent({ url: "http://localhost:5173/oauth/gmail" });
		await outcome(() => start(event));
		expect(jar.get("orders_gmail_state")!.opts?.secure).toBe(false);
	});

	it("refuses non-admins and signed-out visitors", async () => {
		const mentor = await outcome(() =>
			start(makeEvent({ user: { ...admin, role: "mentor" } }).event)
		);
		expect(mentor.status).toBe(403);
		expect((await outcome(() => start(makeEvent({ user: null }).event))).status).toBe(401);
	});

	it("treats a malformed token key as not configured", async () => {
		const { event, jar } = makeEvent({ env: { ...fullEnv, ORDERS_TOKEN_KEY: "not-a-key" } });
		const res = await outcome(() => start(event));
		expect(res.location).toBe("/orders/emails?gmail=setup");
		expect(jar.has("orders_gmail_state")).toBe(false);
	});

	it("sends the admin to setup when settings are missing", async () => {
		const { event, jar } = makeEvent({ env: { GOOGLE_CLIENT_ID: "cid" } });
		const res = await outcome(() => start(event));
		expect(res.location).toBe("/orders/emails?gmail=setup");
		expect(jar.has("orders_gmail_state")).toBe(false);
	});
});

describe("GET /oauth/gmail/callback", () => {
	const cb = "https://portal.example.org/oauth/gmail/callback";
	const okFetch = () =>
		vi.fn(async (input: RequestInfo | URL) =>
			String(input).endsWith("/token")
				? new Response(JSON.stringify({ access_token: "a", refresh_token: "r-token" }))
				: new Response(JSON.stringify({ emailAddress: "orders@example.org" }))
		) as unknown as typeof fetch;

	it("stores the connection when the state matches", async () => {
		const db = createTestDb();
		const { event, deleted } = makeEvent({
			db,
			url: `${cb}?code=c&state=abc`,
			cookie: "abc",
			fetch: okFetch()
		});
		const res = await outcome(() => callback(event));
		expect(res.location).toBe("/orders/emails?gmail=connected");
		expect(deleted).toContain("orders_gmail_state");
		expect(await getConnection(db)).toEqual({ email: "orders@example.org", needsReconnect: false });
	});

	it.each([
		["wrong state", `${cb}?code=c&state=zzz`, "abc"],
		["missing state", `${cb}?code=c`, "abc"],
		["missing cookie", `${cb}?code=c&state=abc`, undefined],
		["pressing Cancel", `${cb}?error=access_denied&state=abc`, "abc"],
		["missing code", `${cb}?state=abc`, "abc"]
	])("fails on %s without calling Google", async (_name, url, cookie) => {
		const db = createTestDb();
		const fetchFn = okFetch();
		const { event, deleted } = makeEvent({ db, url, cookie, fetch: fetchFn });
		const res = await outcome(() => callback(event));
		expect(res.location).toBe("/orders/emails?gmail=failed");
		expect(deleted).toContain("orders_gmail_state");
		expect(fetchFn).not.toHaveBeenCalled();
		expect(await getConnection(db)).toBeNull();
	});

	it("fails when Google gives no refresh token", async () => {
		const db = createTestDb();
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({ access_token: "a" }))) as never;
		const { event } = makeEvent({
			db,
			url: `${cb}?code=c&state=abc`,
			cookie: "abc",
			fetch: fetchFn
		});
		expect((await outcome(() => callback(event))).location).toBe("/orders/emails?gmail=failed");
		expect(await getConnection(db)).toBeNull();
	});

	it("refuses non-admins before touching the cookie", async () => {
		const { event, deleted } = makeEvent({ user: { ...admin, role: "user" }, cookie: "abc" });
		expect((await outcome(() => callback(event))).status).toBe(403);
		expect(deleted).toEqual([]);
	});
});
