import { and, asc, count, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	kvStore,
	orderEmailAttachments,
	orderEmails,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import { localDate } from "$lib/orders/format";
import type { EmailStatus, Reading } from "$lib/orders/types";
import { applyReadings, findDoubt, type Doubt } from "./apply";
import { inChunks, runBatch } from "./batch";
import { registerParcels } from "./easypost";
import { getConnection, GmailError, openGmail, type GmailClient, type GmailEnv } from "./gmail";
import {
	decodeBase64Url,
	htmlToText,
	parseMessage,
	type GmailMessage,
	type ParsedMessage
} from "./gmailMessage";
import { pdfToText, readEmail, type ReaderAi } from "./reader";
import { vendorNameKey, type Vendor } from "./store";
import { forwardedSender, matchVendorByAddress } from "./vendorMatch";

export type SyncEnv = GmailEnv & {
	AI?: Pick<ReaderAi, "run" | "toMarkdown">;
	FORMS_BUCKET: Pick<R2Bucket, "put" | "get" | "delete">;
	EASYPOST_API_KEY?: string;
	ORDERS_AI_MODEL?: string;
};
export type SyncDeps = {
	db: DbInstance;
	env: SyncEnv;
	fetch: typeof fetch;
	now?: () => Date;
	/** Most emails the AI reads in one run. */
	maxRead?: number;
};
export type SyncResult = {
	ok: boolean;
	/** Plain words for the admin. */
	message: string;
	/** Emails stored by this run. */
	found: number;
	/** Emails this run finished reading. */
	read: number;
	/** Emails not stored or not read yet. */
	waiting: number;
};

const CHECKED_KEY = "orders:last-checked";
const TRIES_KEY = "orders:store-tries";
const MAX_STORED = 40;
/** Failures in one run before leaving the rest for the next. */
const MAX_FAILED = 10;
const MAX_TRIES = 5;
const CLAIM_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 30_000;
/** Keeps a row well under D1's 2 MB limit; the AI is sent far less. */
const MAX_TEXT_CHARS = 200_000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const currentTime = (deps: SyncDeps) => deps.now?.() ?? new Date();

/** Only the kind of error: messages can quote an email or an address. */
const logFailure = (what: string, e: unknown) =>
	console.error(what, e instanceof Error ? e.name : "error");

/** One attempt that hangs must not use up the whole run. */
const withTimeout = (fetchFn: typeof fetch): typeof fetch =>
	((input: RequestInfo | URL, init?: RequestInit) =>
		fetchFn(input, {
			...init,
			signal: init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS)
		})) as typeof fetch;

async function readValue(db: DbInstance, key: string): Promise<string | null> {
	const [row] = await db
		.select({ value: kvStore.value })
		.from(kvStore)
		.where(eq(kvStore.key, key))
		.limit(1);
	return row?.value ?? null;
}

async function writeValue(db: DbInstance, key: string, value: string) {
	await db
		.insert(kvStore)
		.values({ key, value })
		.onConflictDoUpdate({ target: kvStore.key, set: { value, updatedAt: new Date() } });
}

/** When the Gmail mailbox was last looked at successfully. */
export async function lastChecked(db: DbInstance): Promise<Date | null> {
	const value = await readValue(db, CHECKED_KEY);
	const date = new Date(value ?? NaN);
	return Number.isNaN(date.getTime()) ? null : date;
}

// ---------------------------------------------------------------------------
// Storing new emails
// ---------------------------------------------------------------------------

/** How often storing each message has failed, by Gmail id. */
async function readTries(db: DbInstance): Promise<Map<string, number>> {
	try {
		const saved = JSON.parse((await readValue(db, TRIES_KEY)) ?? "{}");
		return new Map(
			Object.entries(saved).filter((e): e is [string, number] => Number.isInteger(e[1]))
		);
	} catch {
		return new Map();
	}
}

const senderAddress = (from: string) =>
	(from.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)?.[1] ?? from).trim().toLowerCase();

async function bodyText(gmail: GmailClient, parsed: ParsedMessage): Promise<string> {
	if (parsed.bodyText) return parsed.bodyText;
	const load = async (id: string) =>
		new TextDecoder().decode(await gmail.getAttachment(parsed.gmailId, id));
	const { plain, html } = parsed.bodyAttachmentId;
	const text = plain ? (await load(plain)).trim() : "";
	return text || (html ? htmlToText(await load(html)) : "");
}

/** Copies one attachment to R2. A failure is tried once more, then left: the email matters more. */
async function copyAttachment(
	deps: SyncDeps,
	gmail: GmailClient,
	gmailId: string,
	file: ParsedMessage["attachments"][number],
	r2Key: string
): Promise<boolean> {
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			const bytes = file.attachmentId
				? await gmail.getAttachment(gmailId, file.attachmentId)
				: decodeBase64Url(file.data ?? "");
			await deps.env.FORMS_BUCKET.put(r2Key, bytes, {
				httpMetadata: { contentType: file.contentType }
			});
			return true;
		} catch (e) {
			// The whole message is stored after Gmail is connected again.
			if (e instanceof GmailError && e.kind === "reconnect") throw e;
			logFailure("An order email attachment could not be stored.", e);
		}
	}
	return false;
}

async function isStored(db: DbInstance, gmailId: string): Promise<boolean> {
	const rows = await db
		.select({ id: orderEmails.id })
		.from(orderEmails)
		.where(eq(orderEmails.gmailId, gmailId))
		.limit(1);
	return rows.length > 0;
}

/** False when another run stored this message first. */
async function storeMessage(
	deps: SyncDeps,
	gmail: GmailClient,
	gmailId: string,
	message: GmailMessage
): Promise<boolean> {
	const { db } = deps;
	const parsed = parseMessage({ ...message, id: gmailId });
	const body = await bodyText(gmail, parsed);
	const emailId = crypto.randomUUID();
	const files: (typeof orderEmailAttachments.$inferInsert)[] = [];
	const keys: string[] = [];
	for (const file of parsed.attachments) {
		const id = crypto.randomUUID();
		const r2Key = `orders/${emailId}/${id}`;
		// The row is kept without its file, so a PDF that is missing is not mistaken for no PDF.
		if (await copyAttachment(deps, gmail, gmailId, file, r2Key)) keys.push(r2Key);
		files.push({
			id,
			emailId,
			filename: file.filename,
			contentType: file.contentType,
			size: file.size,
			r2Key
		});
	}
	try {
		// Together, so the email can't be read before its attachments are there.
		await runBatch(db, [
			db.insert(orderEmails).values({
				id: emailId,
				gmailId,
				fromAddress: senderAddress(parsed.from),
				subject: parsed.subject,
				receivedAt: parsed.receivedAt,
				bodyText: body.slice(0, MAX_TEXT_CHARS),
				createdAt: currentTime(deps)
			}),
			...inChunks(files, 12).map((chunk) => db.insert(orderEmailAttachments).values(chunk))
		]);
		return true;
	} catch (e) {
		if (keys.length) await deps.env.FORMS_BUCKET.delete(keys);
		if (await isStored(db, gmailId)) return false;
		throw e;
	}
}

/** A message the app can't open becomes an email for an admin, instead of failing on every run. */
async function storeUnopened(deps: SyncDeps, gmailId: string): Promise<boolean> {
	const now = currentTime(deps);
	const rows = await deps.db
		.insert(orderEmails)
		.values({
			gmailId,
			fromAddress: "",
			subject: "Email that couldn’t be opened",
			receivedAt: now,
			bodyText: "",
			status: "Couldn’t read" satisfies EmailStatus,
			reason: "The app couldn’t open this email. Find it in Gmail and enter the order by hand.",
			result: "Couldn’t be opened",
			createdAt: now
		})
		.onConflictDoNothing()
		.returning({ id: orderEmails.id });
	return rows.length > 0;
}

/** Stores messages not seen before, oldest first. Counts go on `progress` even when this throws. */
async function storeNew(
	deps: SyncDeps,
	gmail: GmailClient,
	progress: { found: number; unstored: number }
): Promise<void> {
	const { db } = deps;
	// Gmail lists newest first.
	const ids = [...new Set(await gmail.listOrderMessageIds())].reverse();
	const known = new Set<string>();
	for (const chunk of inChunks(ids)) {
		const rows = await db
			.select({ gmailId: orderEmails.gmailId })
			.from(orderEmails)
			.where(inArray(orderEmails.gmailId, chunk));
		for (const row of rows) known.add(row.gmailId);
	}
	const saved = await readTries(db);
	const unseen = ids.filter((id) => !known.has(id));
	const tries = new Map(unseen.filter((id) => saved.has(id)).map((id) => [id, saved.get(id)!]));
	const triesOf = (id: string) => tries.get(id) ?? 0;
	const saveTries = () => writeValue(db, TRIES_KEY, JSON.stringify(Object.fromEntries(tries)));
	// Messages that failed before go last, so they can't hold up the others.
	unseen.sort((a, b) => triesOf(a) - triesOf(b));
	progress.unstored = unseen.length;

	let failed = 0;
	for (const id of unseen) {
		if (progress.found >= MAX_STORED || failed >= MAX_FAILED) break;
		try {
			let stored: boolean;
			if (triesOf(id) >= MAX_TRIES) stored = await storeUnopened(deps, id);
			else {
				let message: GmailMessage;
				try {
					message = await gmail.getMessage(id);
				} catch (e) {
					// Gmail being down never makes the app give up on a message.
					tries.set(id, Math.min(triesOf(id) + 1, MAX_TRIES - 1));
					throw e;
				}
				// Counted first: a message that gets the Worker killed leaves no error to catch.
				tries.set(id, triesOf(id) + 1);
				await saveTries();
				stored = await storeMessage(deps, gmail, id, message);
			}
			tries.delete(id);
			progress.unstored--;
			if (stored) progress.found++;
		} catch (e) {
			if (e instanceof GmailError && e.kind === "reconnect") throw e;
			failed++;
			logFailure("An order email could not be stored.", e);
		}
	}
	if (saved.size || tries.size || progress.found) await saveTries();
}

// ---------------------------------------------------------------------------
// Reading one email
// ---------------------------------------------------------------------------

type Email = typeof orderEmails.$inferSelect;
type Outcome = {
	status: EmailStatus;
	reason: string;
	result: string;
	readings?: Reading[];
	vendorId?: string | null;
};

const couldNotRead = (reason: string, result: string): Outcome => ({
	status: "Couldn’t read",
	reason,
	result
});
const GAVE_UP = couldNotRead(
	"The app tried 5 times and couldn’t read this email. Enter the order by hand.",
	"Couldn’t be read after 5 tries"
);
const NO_SENSE = couldNotRead(
	"The app couldn’t make sense of this email. Enter the order by hand.",
	"No usable details found"
);
const SCAN = couldNotRead(
	"The attached PDF is a scan with no readable text. Enter the order from the picture.",
	"Scanned PDF, no text found"
);
const PDF_MISSING = couldNotRead(
	"The app couldn’t save the attached PDF. Find the email in Gmail and enter the order by hand.",
	"The PDF wasn’t saved"
);
const NO_TEXT = couldNotRead(
	"This email has no text the app can read. Enter the order by hand.",
	"No text found"
);

/** Still held by the run that claimed it at `claimedAt`, and not handled by a person since. */
const heldSince = (id: string, claimedAt: Date) =>
	and(eq(orderEmails.id, id), eq(orderEmails.status, "New"), eq(orderEmails.claimedAt, claimedAt));

const claimIsFree = (now: Date) =>
	or(isNull(orderEmails.claimedAt), lt(orderEmails.claimedAt, new Date(now.getTime() - CLAIM_MS)));

/** The text of each PDF, saved after the first time, and why a PDF gave none. */
async function readPdfs(deps: SyncDeps, ai: Pick<ReaderAi, "toMarkdown">, emailId: string) {
	const { db, env } = deps;
	const pdfs = await db
		.select()
		.from(orderEmailAttachments)
		.where(
			and(
				eq(orderEmailAttachments.emailId, emailId),
				eq(orderEmailAttachments.contentType, "application/pdf")
			)
		);
	const texts: { filename: string; text: string }[] = [];
	let problem: Outcome | null = null;
	for (const pdf of pdfs) {
		let text = pdf.text;
		if (text === null) {
			const file = await env.FORMS_BUCKET.get(pdf.r2Key);
			if (!file) {
				problem = PDF_MISSING;
				continue;
			}
			const converted = await pdfToText(ai, {
				name: pdf.filename,
				bytes: await file.arrayBuffer()
			});
			text = (converted ?? "").slice(0, MAX_TEXT_CHARS);
			await db
				.update(orderEmailAttachments)
				.set({ text })
				.where(eq(orderEmailAttachments.id, pdf.id));
		}
		if (text) texts.push({ filename: pdf.filename, text });
		else problem ??= SCAN;
	}
	return { texts, problem };
}

/** The sender to learn a new vendor's domain from: never the team's own. */
async function vendorSender(db: DbInstance, email: Email, forwarded: string | null) {
	const address = forwarded ?? email.fromAddress;
	const domain = (a: string | undefined) => a?.split("@")[1]?.toLowerCase();
	const own = domain((await getConnection(db))?.email);
	return own && domain(address) === own ? "" : address;
}

/** Reads a claimed email and applies it. Throws for a temporary failure; null when the claim was lost. */
async function readClaimed(
	deps: SyncDeps,
	ai: Pick<ReaderAi, "run" | "toMarkdown">,
	email: Email,
	renewClaim: () => Promise<boolean>
): Promise<Outcome | null> {
	const { db, env } = deps;
	const { texts, problem } = await readPdfs(deps, ai, email.id);
	if (!email.bodyText.trim() && !texts.length) return problem ?? NO_TEXT;

	const vendors = await db.select().from(orderVendors);
	const forwarded = forwardedSender(email.bodyText);
	let vendor: Vendor | null =
		matchVendorByAddress(email.fromAddress, vendors) ??
		(forwarded ? matchVendorByAddress(forwarded, vendors) : null);

	const read = async (instructions: string) => {
		const answer = await readEmail(
			ai,
			{
				subject: email.subject,
				from: email.fromAddress,
				body: email.bodyText,
				attachments: texts,
				instructions
			},
			{ model: env.ORDERS_AI_MODEL }
		);
		if (answer.ok) return answer.readings;
		if (answer.kind === "temporary") throw new Error("The AI could not be reached.");
		return null;
	};

	const used = vendor?.instructions.trim() ?? "";
	let readings = await read(used);
	if (readings && !used) {
		const name = readings.find((r) => r.vendor.trim())?.vendor;
		const named = name ? vendors.find((v) => v.nameKey === vendorNameKey(name)) : undefined;
		if (named?.instructions.trim()) {
			vendor = named;
			readings = await read(named.instructions);
		} else vendor ??= named ?? null;
	}
	if (!readings) return { ...NO_SENSE, vendorId: vendor?.id };
	if (problem && readings.every((r) => r.type === "none")) {
		return { ...problem, vendorId: vendor?.id };
	}

	const held = (doubt: Doubt): Outcome => ({ ...doubt, readings, vendorId: vendor?.id });
	const doubt = await findDoubt(db, readings);
	if (doubt) return held(doubt);

	// Another run may have taken over while the AI was answering.
	if (!(await renewClaim())) return null;
	const sender = await vendorSender(db, email, forwarded);
	// Before the readings are stored: the old ones tell it what changed.
	const applied = await applyReadings(db, { id: email.id, fromAddress: sender }, readings, "fill");
	if (applied.doubt) return held(applied.doubt);

	let vendorId = vendor?.id;
	if (!vendorId && applied.orderIds.length) {
		const [order] = await db
			.select({ vendorId: orders.vendorId })
			.from(orders)
			.where(eq(orders.id, applied.orderIds[0]));
		vendorId = order?.vendorId;
	}
	return {
		status: readings.every((r) => r.type === "none") ? "Not an order" : "Read",
		reason: "",
		result: applied.result,
		readings,
		vendorId
	};
}

/** Reads one waiting email. Null when it is not waiting, or another run has it. */
export async function processEmail(deps: SyncDeps, emailId: string): Promise<EmailStatus | null> {
	const { db } = deps;
	const ai = deps.env.AI;
	if (!ai) return null;

	let claimedAt = currentTime(deps);
	// The attempt counts from here: a Worker that is killed gets no chance to count it later.
	const [email] = await db
		.update(orderEmails)
		.set({ claimedAt, attempts: sql`${orderEmails.attempts} + 1` })
		.where(and(eq(orderEmails.id, emailId), eq(orderEmails.status, "New"), claimIsFree(claimedAt)))
		.returning();
	if (!email) return null;

	const renewClaim = async () => {
		const next = currentTime(deps);
		const rows = await db
			.update(orderEmails)
			.set({ claimedAt: next })
			.where(heldSince(emailId, claimedAt))
			.returning({ id: orderEmails.id });
		if (rows.length) claimedAt = next;
		return rows.length > 0;
	};
	const finish = async ({ status, reason, result, readings, vendorId }: Outcome) => {
		const rows = await db
			.update(orderEmails)
			.set({
				status,
				reason,
				result,
				...(readings ? { readings } : {}),
				...(vendorId ? { vendorId } : {}),
				claimedAt: null,
				version: sql`${orderEmails.version} + 1`
			})
			.where(heldSince(emailId, claimedAt))
			.returning({ id: orderEmails.id });
		return rows.length ? status : null;
	};

	if (email.attempts > MAX_TRIES) return finish(GAVE_UP);
	try {
		const outcome = await readClaimed(deps, ai, email, renewClaim);
		return outcome && (await finish(outcome));
	} catch (e) {
		logFailure("An order email could not be read yet.", e);
		if (email.attempts >= MAX_TRIES) return finish(GAVE_UP);
		const released = await db
			.update(orderEmails)
			.set({ claimedAt: null })
			.where(heldSince(emailId, claimedAt))
			.returning({ id: orderEmails.id });
		return released.length ? "New" : null;
	}
}

/** Reads waiting emails, oldest first. Returns how many were finished. */
async function readWaiting(deps: SyncDeps): Promise<number> {
	const { db, maxRead = 10 } = deps;
	const next = await db
		.select({ id: orderEmails.id })
		.from(orderEmails)
		.where(and(eq(orderEmails.status, "New"), claimIsFree(currentTime(deps))))
		.orderBy(asc(orderEmails.receivedAt))
		.limit(maxRead);
	let read = 0;
	for (const { id } of next) {
		try {
			const status = await processEmail(deps, id);
			if (status && status !== "New") read++;
		} catch (e) {
			logFailure("An order email could not be processed.", e);
		}
	}
	return read;
}

// ---------------------------------------------------------------------------
// The whole run
// ---------------------------------------------------------------------------

/** Stores new emails, reads waiting ones and registers parcels. Each stage runs even if another fails. */
export async function syncOrders(given: SyncDeps): Promise<SyncResult> {
	const deps = { ...given, fetch: withTimeout(given.fetch) };
	const { db, env, fetch: fetchFn } = deps;
	const problems: string[] = [];
	const progress = { found: 0, unstored: 0 };
	let read = 0;
	let unread = 0;

	try {
		const gmail = await openGmail(db, env, fetchFn);
		if (!gmail) problems.push("Gmail isn’t connected yet.");
		else {
			await storeNew(deps, gmail, progress);
			await writeValue(db, CHECKED_KEY, currentTime(deps).toISOString());
		}
	} catch (e) {
		logFailure("Order emails could not be fetched.", e);
		if (!(e instanceof GmailError)) problems.push("New emails couldn’t be saved. Try again later.");
		else if (e.kind === "reconnect") problems.push("Gmail needs to be connected again.");
		else problems.push(e.message);
	}

	if (!env.AI) problems.push("The AI that reads emails isn’t set up.");
	try {
		if (env.AI) read = await readWaiting(deps);
		const [row] = await db
			.select({ n: count() })
			.from(orderEmails)
			.where(eq(orderEmails.status, "New"));
		unread = row.n;
	} catch (e) {
		logFailure("Order emails could not be read.", e);
		problems.push("Stored emails couldn’t be read. Try again later.");
	}

	if (env.EASYPOST_API_KEY) {
		try {
			await registerParcels(db, fetchFn, env.EASYPOST_API_KEY, localDate(currentTime(deps)));
		} catch (e) {
			logFailure("Parcels could not be registered.", e);
		}
	}

	const { found } = progress;
	const waiting = progress.unstored + unread;
	const news = [
		...(found ? [`Found ${plural(found, "new email")}.`] : []),
		...(read ? [`Read ${plural(read, "email")}.`] : []),
		...(waiting
			? [`${plural(waiting, "email")} ${waiting === 1 ? "is" : "are"} still waiting.`]
			: [])
	];
	if (!news.length && !problems.length) news.push("No new emails.");
	return {
		ok: problems.length === 0,
		message: [...problems, ...news].join(" "),
		found,
		read,
		waiting
	};
}
