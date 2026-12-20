import { and, eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { kvStore } from "$lib/server/db/schema";
import { decodeBase64Url, type GmailMessage } from "./gmailMessage";
import { open, seal } from "./secretBox";

const KV_KEY = "orders:gmail";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const LABEL_NAME = "orders";

type Fetch = typeof fetch;

export type GmailEnv = {
	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	ORDERS_TOKEN_KEY?: string;
};

/** Messages never carry token text or response bodies. */
export class GmailError extends Error {
	constructor(
		readonly kind: "reconnect" | "temporary",
		message: string
	) {
		super(message);
		this.name = "GmailError";
	}
}

type Stored = { sealedRefreshToken: string; email: string; needsReconnect: boolean };

export function consentUrl(p: { clientId: string; redirectUri: string; state: string }): string {
	const url = new URL(AUTH_URL);
	url.searchParams.set("client_id", p.clientId);
	url.searchParams.set("redirect_uri", p.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", SCOPE);
	url.searchParams.set("access_type", "offline");
	url.searchParams.set("prompt", "consent");
	url.searchParams.set("state", p.state);
	return url.toString();
}

/** Lenient: for error replies, where an unreadable body just means "no details". */
async function readJsonLenient(res: Response): Promise<Record<string, unknown>> {
	try {
		const body = await res.json();
		return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** Strict: a successful reply that can't be read is a failure. */
async function readJsonStrict(res: Response): Promise<Record<string, unknown>> {
	try {
		const body = await res.json();
		if (body && typeof body === "object" && !Array.isArray(body)) {
			return body as Record<string, unknown>;
		}
	} catch {
		// fall through
	}
	throw new GmailError("temporary", "Google sent a reply that could not be read.");
}

/** A rejected fetch becomes a GmailError; the underlying error text is dropped. */
async function send(fetchFn: Fetch, url: string, init?: RequestInit): Promise<Response> {
	try {
		return await fetchFn(url, init);
	} catch {
		throw new GmailError("temporary", "Could not reach Google.");
	}
}

/** True when the key is base64 for exactly 32 bytes. */
export function tokenKeyIsValid(key: string | undefined): boolean {
	if (!key) return false;
	try {
		return atob(key.trim()).length === 32;
	} catch {
		return false;
	}
}

/** Trades the sign-in code for a refresh token and finds out which mailbox it belongs to. */
export async function exchangeCode(
	p: { clientId: string; clientSecret: string; redirectUri: string; code: string },
	fetchFn: Fetch
): Promise<{ refreshToken: string; email: string }> {
	const res = await send(fetchFn, TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: p.code,
			client_id: p.clientId,
			client_secret: p.clientSecret,
			redirect_uri: p.redirectUri
		})
	});
	if (!res.ok) throw new GmailError("temporary", "Google did not accept the sign-in code.");
	const body = await readJsonStrict(res);
	const refreshToken = body.refresh_token;
	const accessToken = body.access_token;
	if (typeof refreshToken !== "string" || !refreshToken || typeof accessToken !== "string") {
		throw new GmailError("temporary", "Google did not return a refresh token.");
	}
	const profile = await send(fetchFn, `${API}/profile`, {
		headers: { Authorization: `Bearer ${accessToken}` }
	});
	if (!profile.ok) throw new GmailError("temporary", "Could not read the Gmail address.");
	const email = (await readJsonStrict(profile)).emailAddress;
	if (typeof email !== "string" || !email) {
		throw new GmailError("temporary", "Could not read the Gmail address.");
	}
	return { refreshToken, email };
}

async function writeStored(db: DbInstance, stored: Stored) {
	const value = JSON.stringify(stored);
	await db
		.insert(kvStore)
		.values({ key: KV_KEY, value })
		.onConflictDoUpdate({ target: kvStore.key, set: { value, updatedAt: new Date() } });
}

/** `raw` is the exact stored text, so a later write can be conditional on nothing having changed. */
async function readStored(db: DbInstance): Promise<(Stored & { raw: string }) | null> {
	const [row] = await db.select().from(kvStore).where(eq(kvStore.key, KV_KEY));
	if (!row) return null;
	try {
		const parsed = JSON.parse(row.value) as Stored;
		if (typeof parsed.sealedRefreshToken !== "string" || typeof parsed.email !== "string") {
			return null;
		}
		return { ...parsed, needsReconnect: !!parsed.needsReconnect, raw: row.value };
	} catch {
		return null;
	}
}

export async function saveConnection(
	db: DbInstance,
	connection: { refreshToken: string; email: string },
	key: string
): Promise<void> {
	await writeStored(db, {
		sealedRefreshToken: await seal(connection.refreshToken, key),
		email: connection.email,
		needsReconnect: false
	});
}

export async function getConnection(
	db: DbInstance
): Promise<{ email: string; needsReconnect: boolean } | null> {
	const stored = await readStored(db);
	return stored ? { email: stored.email, needsReconnect: stored.needsReconnect } : null;
}

export type GmailClient = {
	listOrderMessageIds(): Promise<string[]>;
	getMessage(id: string): Promise<GmailMessage>;
	getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array>;
};

/**
 * Flags the connection only if it is still exactly what was read, so a reconnection that happened
 * in the meantime is never overwritten. Zero rows changed means someone else already moved on.
 */
async function markNeedsReconnect(db: DbInstance, stored: Stored & { raw: string }) {
	const value = JSON.stringify({
		sealedRefreshToken: stored.sealedRefreshToken,
		email: stored.email,
		needsReconnect: true
	});
	await db
		.update(kvStore)
		.set({ value, updatedAt: new Date() })
		.where(and(eq(kvStore.key, KV_KEY), eq(kvStore.value, stored.raw)))
		.returning({ key: kvStore.key });
}

const RECONNECT_MESSAGE = "Gmail needs to be reconnected.";

/** Null when Gmail is not connected. Throws `reconnect` when the stored connection is unusable. */
export async function openGmail(
	db: DbInstance,
	env: GmailEnv,
	fetchFn: Fetch
): Promise<GmailClient | null> {
	const stored = await readStored(db);
	if (!stored) return null;
	if (stored.needsReconnect) throw new GmailError("reconnect", RECONNECT_MESSAGE);
	if (
		!env.GOOGLE_CLIENT_ID ||
		!env.GOOGLE_CLIENT_SECRET ||
		!tokenKeyIsValid(env.ORDERS_TOKEN_KEY)
	) {
		throw new GmailError("temporary", "Gmail settings are missing.");
	}
	const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = env;
	const tokenKey = env.ORDERS_TOKEN_KEY as string;

	let accessToken: string | null = null;

	const refresh = async (): Promise<string> => {
		let refreshToken: string;
		try {
			refreshToken = await open(stored.sealedRefreshToken, tokenKey);
		} catch {
			await markNeedsReconnect(db, stored);
			throw new GmailError("reconnect", RECONNECT_MESSAGE);
		}
		const res = await send(fetchFn, TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: clientId,
				client_secret: clientSecret
			})
		});
		if (!res.ok) {
			if ((await readJsonLenient(res)).error === "invalid_grant") {
				await markNeedsReconnect(db, stored);
				throw new GmailError("reconnect", RECONNECT_MESSAGE);
			}
			throw new GmailError("temporary", "Google would not refresh the Gmail connection.");
		}
		const body = await readJsonStrict(res);
		if (typeof body.access_token !== "string" || !body.access_token) {
			throw new GmailError("temporary", "Google would not refresh the Gmail connection.");
		}
		return body.access_token;
	};

	const call = async (path: string): Promise<Record<string, unknown>> => {
		for (let attempt = 0; attempt < 2; attempt++) {
			accessToken ??= await refresh();
			const res = await send(fetchFn, `${API}${path}`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			});
			if (res.status === 401 && attempt === 0) {
				accessToken = null;
				continue;
			}
			if (!res.ok) throw new GmailError("temporary", `Gmail answered with status ${res.status}.`);
			return readJsonStrict(res);
		}
		throw new GmailError("temporary", "Gmail did not accept the saved connection.");
	};

	const unexpected = () =>
		new GmailError("temporary", "Gmail sent a reply in an unexpected shape.");

	return {
		async listOrderMessageIds() {
			const labels = (await call("/labels")).labels;
			if (!Array.isArray(labels)) throw unexpected();
			const label = labels.find(
				(l) => l && typeof l.name === "string" && l.name.toLowerCase() === LABEL_NAME
			);
			if (!label || typeof label.id !== "string") {
				throw new GmailError("temporary", "Gmail has no label named orders.");
			}
			const ids: string[] = [];
			let pageToken: string | undefined;
			do {
				const query = new URLSearchParams({ labelIds: label.id, maxResults: "500" });
				if (pageToken) query.set("pageToken", pageToken);
				const page = await call(`/messages?${query}`);
				if (page.messages !== undefined) {
					if (!Array.isArray(page.messages)) throw unexpected();
					for (const m of page.messages) {
						if (!m || typeof m.id !== "string") throw unexpected();
						ids.push(m.id);
					}
				}
				pageToken = typeof page.nextPageToken === "string" ? page.nextPageToken : undefined;
			} while (pageToken);
			return ids;
		},
		async getMessage(id) {
			const message = await call(`/messages/${encodeURIComponent(id)}?format=full`);
			if (typeof message.id !== "string") throw unexpected();
			return message as unknown as GmailMessage;
		},
		async getAttachment(messageId, attachmentId) {
			const body = await call(
				`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`
			);
			if (typeof body.data !== "string") throw unexpected();
			try {
				return decodeBase64Url(body.data);
			} catch {
				throw unexpected();
			}
		}
	};
}
