import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as table from "$lib/server/db/schema";
import { createTestDb } from "./testDb";
import {
	consentUrl,
	exchangeCode,
	GmailError,
	getConnection,
	openGmail,
	saveConnection,
	tokenKeyIsValid
} from "./gmail";
import { open } from "./secretBox";

const KEY = btoa(String.fromCharCode(...new Array(32).fill(7)));
const env = { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", ORDERS_TOKEN_KEY: KEY };
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;
function fakeFetch(handler: Handler) {
	const calls: { url: URL; init?: RequestInit }[] = [];
	const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push({ url, init });
		return handler(url, init);
	});
	return { fn: fn as unknown as typeof fetch, calls };
}

async function connected(token = "REFRESH-TOKEN-TEXT") {
	const db = createTestDb();
	await saveConnection(db, { refreshToken: token, email: "orders@example.org" }, KEY);
	return db;
}

describe("consentUrl", () => {
	it("asks for read-only offline access with a consent prompt", () => {
		const url = new URL(consentUrl({ clientId: "cid", redirectUri: "https://x/cb", state: "st" }));
		expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
		expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
		expect(url.searchParams.get("access_type")).toBe("offline");
		expect(url.searchParams.get("prompt")).toBe("consent");
		expect(url.searchParams.get("state")).toBe("st");
		expect(url.searchParams.get("redirect_uri")).toBe("https://x/cb");
	});
});

describe("connection storage", () => {
	it("stores the token sealed and never returns it", async () => {
		const db = await connected();
		const [row] = await db
			.select()
			.from(table.kvStore)
			.where(eq(table.kvStore.key, "orders:gmail"));
		expect(row.value).not.toContain("REFRESH-TOKEN-TEXT");
		const stored = JSON.parse(row.value);
		expect(await open(stored.sealedRefreshToken, KEY)).toBe("REFRESH-TOKEN-TEXT");
		const connection = await getConnection(db);
		expect(connection).toEqual({ email: "orders@example.org", needsReconnect: false });
	});

	it("reports no connection, and null from openGmail", async () => {
		const db = createTestDb();
		expect(await getConnection(db)).toBeNull();
		expect(await openGmail(db, env, fakeFetch(() => json({})).fn)).toBeNull();
	});
});

describe("exchangeCode", () => {
	const params = {
		clientId: "cid",
		clientSecret: "cs",
		redirectUri: "https://x/cb",
		code: "the-code"
	};

	it("returns the refresh token and mailbox address", async () => {
		const { fn, calls } = fakeFetch((url) =>
			url.pathname === "/token"
				? json({ access_token: "acc", refresh_token: "ref" })
				: json({ emailAddress: "orders@example.org" })
		);
		expect(await exchangeCode(params, fn)).toEqual({
			refreshToken: "ref",
			email: "orders@example.org"
		});
		expect(calls[0].url.href).toBe("https://oauth2.googleapis.com/token");
		expect(String(calls[0].init?.body)).toContain("code=the-code");
		expect(calls[1].url.href).toBe("https://gmail.googleapis.com/gmail/v1/users/me/profile");
	});

	it("fails without a refresh token, and on a rejected code, without leaking text", async () => {
		const noRefresh = fakeFetch(() => json({ access_token: "SECRET-ACCESS" }));
		const err = await exchangeCode(params, noRefresh.fn).catch((e) => e);
		expect(err).toBeInstanceOf(GmailError);
		expect(err.message).not.toContain("SECRET-ACCESS");
		const rejected = fakeFetch(() => json({ error: "bad", error_description: "LEAKY" }, 400));
		const err2 = await exchangeCode(params, rejected.fn).catch((e) => e);
		expect(err2).toBeInstanceOf(GmailError);
		expect(err2.message).not.toContain("LEAKY");
	});
});

describe("openGmail", () => {
	it("refreshes, finds the label ignoring case and pages through messages", async () => {
		const db = await connected();
		const { fn, calls } = fakeFetch((url) => {
			if (url.pathname === "/token") return json({ access_token: "acc1" });
			if (url.pathname.endsWith("/labels")) {
				return json({
					labels: [
						{ id: "L1", name: "INBOX" },
						{ id: "L2", name: "Orders" }
					]
				});
			}
			if (url.pathname.endsWith("/messages")) {
				return url.searchParams.get("pageToken")
					? json({ messages: [{ id: "m3" }] })
					: json({ messages: [{ id: "m1" }, { id: "m2" }], nextPageToken: "p2" });
			}
			return json({}, 404);
		});
		const gmail = await openGmail(db, env, fn);
		expect(await gmail!.listOrderMessageIds()).toEqual(["m1", "m2", "m3"]);
		const lists = calls.filter((c) => c.url.pathname.endsWith("/messages"));
		expect(lists).toHaveLength(2);
		expect(lists[0].url.searchParams.get("labelIds")).toBe("L2");
		expect(lists[0].url.searchParams.get("maxResults")).toBe("500");
		expect((lists[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer acc1");
		const refreshBody = String(calls[0].init?.body);
		expect(refreshBody).toContain("grant_type=refresh_token");
		expect(refreshBody).toContain("refresh_token=REFRESH-TOKEN-TEXT");
		expect(calls.filter((c) => c.url.pathname === "/token")).toHaveLength(1);
	});

	it("refreshes again when the access token has expired", async () => {
		const db = await connected();
		let tokens = 0;
		const { fn, calls } = fakeFetch((url, init) => {
			if (url.pathname === "/token") return json({ access_token: `acc${++tokens}` });
			const auth = (init?.headers as Record<string, string>).Authorization;
			return auth === "Bearer acc1" ? json({}, 401) : json({ id: "m1", payload: {} });
		});
		const gmail = await openGmail(db, env, fn);
		expect(await gmail!.getMessage("m1")).toEqual({ id: "m1", payload: {} });
		expect(tokens).toBe(2);
		expect(calls.map((c) => c.url.pathname.split("/").pop())).toEqual([
			"token",
			"m1",
			"token",
			"m1"
		]);
	});

	it("reports a missing orders label as a temporary problem", async () => {
		const db = await connected();
		const { fn } = fakeFetch((url) =>
			url.pathname === "/token"
				? json({ access_token: "a" })
				: json({ labels: [{ id: "1", name: "INBOX" }] })
		);
		const err = await (await openGmail(db, env, fn))!.listOrderMessageIds().catch((e) => e);
		expect(err).toBeInstanceOf(GmailError);
		expect(err.kind).toBe("temporary");
		expect(err.message).toBe("Gmail has no label named orders.");
	});

	it("marks the connection for reconnecting on invalid_grant", async () => {
		const db = await connected();
		const { fn } = fakeFetch(() => json({ error: "invalid_grant" }, 400));
		const gmail = await openGmail(db, env, fn);
		const err = await gmail!.listOrderMessageIds().catch((e) => e);
		expect(err).toBeInstanceOf(GmailError);
		expect(err.kind).toBe("reconnect");
		expect(await getConnection(db)).toEqual({ email: "orders@example.org", needsReconnect: true });
		const again = await openGmail(db, env, fn).catch((e) => e);
		expect(again.kind).toBe("reconnect");
	});

	it("treats other refresh failures as temporary and leaves the connection alone", async () => {
		const db = await connected();
		const { fn } = fakeFetch(() => json({ error: "server_error" }, 500));
		const err = await (await openGmail(db, env, fn))!.getMessage("m1").catch((e) => e);
		expect(err.kind).toBe("temporary");
		expect((await getConnection(db))!.needsReconnect).toBe(false);
	});

	it("downloads an attachment as bytes", async () => {
		const db = await connected();
		const { fn, calls } = fakeFetch((url) =>
			url.pathname === "/token" ? json({ access_token: "a" }) : json({ data: "aGk_-A", size: 4 })
		);
		const bytes = await (await openGmail(db, env, fn))!.getAttachment("m1", "att1");
		expect([...bytes]).toEqual([
			...atob("aGk/+A==")
				.split("")
				.map((c) => c.charCodeAt(0))
		]);
		expect(calls[1].url.pathname).toBe("/gmail/v1/users/me/messages/m1/attachments/att1");
	});
});

describe("failure handling", () => {
	const tokenOk = (url: URL) => url.pathname === "/token";

	it("turns a rejected fetch into a temporary GmailError", async () => {
		const db = await connected();
		const boom = (async () => {
			throw new TypeError("network SECRET-DETAIL");
		}) as unknown as typeof fetch;
		const gmail = await openGmail(db, env, boom);
		const err = await gmail!.listOrderMessageIds().catch((e) => e);
		expect(err).toBeInstanceOf(GmailError);
		expect(err.kind).toBe("temporary");
		expect(err.message).not.toContain("SECRET-DETAIL");
		const ex = await exchangeCode(
			{ clientId: "c", clientSecret: "s", redirectUri: "r", code: "c" },
			boom
		).catch((e) => e);
		expect(ex).toBeInstanceOf(GmailError);
	});

	it("turns unreadable or oddly shaped successful replies into temporary errors", async () => {
		const bad = async (
			handler: Handler,
			call: (g: NonNullable<Awaited<ReturnType<typeof openGmail>>>) => Promise<unknown>
		) => {
			const db = await connected();
			const { fn } = fakeFetch((url, init) =>
				tokenOk(url) ? json({ access_token: "a" }) : handler(url, init)
			);
			const err = (await call((await openGmail(db, env, fn))!).catch((e) => e)) as GmailError;
			expect(err).toBeInstanceOf(GmailError);
			expect(err.kind).toBe("temporary");
		};
		const html = () => new Response("<html>oops</html>", { status: 200 });
		await bad(html, (g) => g.listOrderMessageIds());
		await bad(
			() => json({ labels: "nope" }),
			(g) => g.listOrderMessageIds()
		);
		await bad(
			(url) =>
				url.pathname.endsWith("/labels")
					? json({ labels: [{ id: "L", name: "orders" }] })
					: json({ messages: "nope" }),
			(g) => g.listOrderMessageIds()
		);
		await bad(
			(url) =>
				url.pathname.endsWith("/labels") ? json({ labels: [{ id: "L", name: "orders" }] }) : html(),
			(g) => g.listOrderMessageIds()
		);
		await bad(html, (g) => g.getMessage("m1"));
		await bad(
			() => json({ nothing: true }),
			(g) => g.getMessage("m1")
		);
		await bad(html, (g) => g.getAttachment("m1", "a"));
	});

	it("fails with temporary when the access token is rejected twice", async () => {
		const db = await connected();
		const { fn, calls } = fakeFetch((url) =>
			tokenOk(url) ? json({ access_token: "a" }) : json({}, 401)
		);
		const err = await (await openGmail(db, env, fn))!.getMessage("m1").catch((e) => e);
		expect(err).toBeInstanceOf(GmailError);
		expect(err.kind).toBe("temporary");
		expect(calls.filter((c) => c.url.pathname === "/token")).toHaveLength(2);
	});

	it("asks for a reconnect and flags the connection when the key cannot open the token", async () => {
		const db = await connected();
		const otherKey = btoa(String.fromCharCode(...new Array(32).fill(9)));
		const { fn, calls } = fakeFetch(() => json({ access_token: "a" }));
		const gmail = await openGmail(db, { ...env, ORDERS_TOKEN_KEY: otherKey }, fn);
		const err = await gmail!.getMessage("m1").catch((e) => e);
		expect(err.kind).toBe("reconnect");
		expect(calls).toHaveLength(0);
		expect((await getConnection(db))!.needsReconnect).toBe(true);
	});

	it("does not overwrite a reconnection that happened during the refresh", async () => {
		const db = await connected("OLD-TOKEN");
		const { fn } = fakeFetch(async () => {
			await saveConnection(db, { refreshToken: "NEW-TOKEN", email: "new@example.org" }, KEY);
			return json({ error: "invalid_grant" }, 400);
		});
		const err = await (await openGmail(db, env, fn))!.getMessage("m1").catch((e) => e);
		expect(err.kind).toBe("reconnect");
		expect(await getConnection(db)).toEqual({ email: "new@example.org", needsReconnect: false });
	});

	it("accepts only a 32-byte base64 token key", () => {
		expect(tokenKeyIsValid(KEY)).toBe(true);
		expect(tokenKeyIsValid("short")).toBe(false);
		expect(tokenKeyIsValid("!!!notbase64!!!")).toBe(false);
		expect(tokenKeyIsValid(btoa("x".repeat(31)))).toBe(false);
	});
});
