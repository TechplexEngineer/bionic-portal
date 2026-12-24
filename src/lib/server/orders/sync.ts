import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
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
import { settleVendor } from "./doubts";
import { registerParcels } from "./easypost";
import { GmailError, openGmail, type GmailClient, type GmailEnv } from "./gmail";
import {
	decodeBase64Url,
	htmlToText,
	MAX_ATTACHMENT_BYTES,
	parseMessage,
	type GmailMessage,
	type ParsedMessage
} from "./gmailMessage";
import { isQuotaError, pdfToText, readEmail, type ReaderAi } from "./reader";
import type { KnownType } from "./prompt";
import { bareAddress } from "./vendorMatch";
import {
	BODY_ONLY,
	claimIsFree,
	namedVendor,
	senderVendor,
	vendorSender,
	WITHOUT_FILE
} from "./waiting";

export type SyncEnv = GmailEnv & {
	AI?: Pick<ReaderAi, "run" | "toMarkdown">;
	FORMS_BUCKET: Pick<R2Bucket, "put" | "get">;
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
const FETCH_TIMEOUT_MS = 30_000;
/** Two reads by two models still end within the claim. */
const AI_TIMEOUT_MS = 90_000;
/** How long each stage may go on starting emails. */
const STAGE_MS = 4 * 60_000;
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

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("The AI took too long.")), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

type Ai = Pick<ReaderAi, "run" | "toMarkdown">;
const withAiTimeout = (ai: Ai): Ai => ({
	run: (model, input) => within(AI_TIMEOUT_MS, ai.run(model, input)),
	toMarkdown: (input) => within(AI_TIMEOUT_MS, ai.toMarkdown(input))
});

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

/** The app can't make sense of the message itself, so trying again won't help. */
class UnparseableError extends Error {
	constructor() {
		super("The message could not be parsed.");
		this.name = "UnparseableError";
	}
}

function parse(message: GmailMessage): ParsedMessage {
	try {
		return parseMessage(message);
	} catch {
		throw new UnparseableError();
	}
}

async function bodyText(gmail: GmailClient, parsed: ParsedMessage): Promise<string> {
	if (parsed.bodyText) return parsed.bodyText;
	const load = async (id: string) =>
		new TextDecoder().decode(await gmail.getAttachment(parsed.gmailId, id));
	const { plain, html } = parsed.bodyAttachmentId;
	const text = plain ? (await load(plain)).trim() : "";
	return text || (html ? htmlToText(await load(html)) : "");
}

/**
 * Copies one attachment to R2. A failure is tried once more, then fails the message so the next run
 * tries again; on the last try it returns false, because the email matters more.
 */
async function copyAttachment(
	deps: SyncDeps,
	gmail: GmailClient,
	gmailId: string,
	file: ParsedMessage["attachments"][number],
	r2Key: string,
	lastTry: boolean
): Promise<boolean> {
	for (let attempt = 1; ; attempt++) {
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
			if (attempt < 2) continue;
			if (!lastTry) throw e;
			return false;
		}
	}
}

async function storedId(db: DbInstance, gmailId: string): Promise<string | null> {
	const rows = await db
		.select({ id: orderEmails.id })
		.from(orderEmails)
		.where(eq(orderEmails.gmailId, gmailId))
		.limit(1);
	return rows[0]?.id ?? null;
}

/** False when another run stored this message first. */
async function storeMessage(
	deps: SyncDeps,
	gmail: GmailClient,
	gmailId: string,
	message: GmailMessage,
	lastTry: boolean
): Promise<boolean> {
	const { db } = deps;
	const parsed = parse({ ...message, id: gmailId });
	const body = await bodyText(gmail, parsed);
	const emailId = crypto.randomUUID();
	const files: (typeof orderEmailAttachments.$inferInsert)[] = [];
	for (const [n, file] of parsed.attachments.entries()) {
		// The same key on every try, so a retry or an overlapping run writes the same file again.
		const r2Key = `orders/${gmailId}/${n}`;
		// The row is kept even without its file, so a missing or too large file is not mistaken for none.
		if (!file.tooLarge) await copyAttachment(deps, gmail, gmailId, file, r2Key, lastTry);
		files.push({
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
				fromAddress: bareAddress(parsed.from) ?? parsed.from.trim(),
				subject: parsed.subject,
				receivedAt: parsed.receivedAt,
				bodyText: body.slice(0, MAX_TEXT_CHARS),
				createdAt: currentTime(deps)
			}),
			...inChunks(files, 12).map((chunk) => db.insert(orderEmailAttachments).values(chunk))
		]);
		return true;
	} catch (e) {
		// Stored after all: by another run, or by this one when only the reply was lost.
		const stored = await storedId(db, gmailId);
		if (!stored) throw e;
		return stored === emailId;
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

	const stopAt = currentTime(deps).getTime() + STAGE_MS;
	let failed = 0;
	for (const id of unseen) {
		if (progress.found >= MAX_STORED || failed >= MAX_FAILED) break;
		if (currentTime(deps).getTime() >= stopAt) break;
		try {
			let stored: boolean;
			if (triesOf(id) >= MAX_TRIES) stored = await storeUnopened(deps, id);
			else {
				// Counted first: a message that gets the Worker killed leaves no error to catch.
				tries.set(id, triesOf(id) + 1);
				await saveTries();
				const message = await gmail.getMessage(id);
				stored = await storeMessage(deps, gmail, id, message, triesOf(id) >= MAX_TRIES);
			}
			tries.delete(id);
			progress.unstored--;
			if (stored) progress.found++;
		} catch (e) {
			// Gmail or storage being down never makes the app give up on a message.
			if (!(e instanceof UnparseableError)) {
				tries.set(id, Math.min(triesOf(id), MAX_TRIES - 1));
			}
			if (e instanceof GmailError && e.kind === "reconnect") {
				await saveTries();
				throw e;
			}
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
const PDF_FAILED = couldNotRead(
	"The app couldn’t open the attached PDF. Enter the order from the PDF.",
	"The PDF couldn’t be opened"
);
const TOO_LARGE = couldNotRead(
	"The attached file is too large for the app (over 10 MB). Find the email in Gmail and enter the order by hand.",
	"An attached file was too large"
);
const NO_TEXT = couldNotRead(
	"This email has no text the app can read. Enter the order by hand.",
	"No text found"
);

/** Still held by the run that claimed it at `claimedAt`, and not handled by a person since. */
const heldSince = (id: string, claimedAt: Date) =>
	and(eq(orderEmails.id, id), eq(orderEmails.status, "New"), eq(orderEmails.claimedAt, claimedAt));

/** The text of each PDF, saved after the first time, and why a file gave none. */
async function readPdfs(deps: SyncDeps, ai: Ai, email: Email) {
	const { db, env } = deps;
	const files = await db
		.select()
		.from(orderEmailAttachments)
		.where(eq(orderEmailAttachments.emailId, email.id));
	const fits = files.filter((f) => f.size <= MAX_ATTACHMENT_BYTES);
	const pdfs = fits.filter((f) => f.contentType === "application/pdf");
	const texts: { filename: string; text: string }[] = [];
	let problem: Outcome | null = fits.length < files.length ? TOO_LARGE : null;
	for (const pdf of pdfs) {
		let text = pdf.text;
		if (text === null) {
			const file = await env.FORMS_BUCKET.get(pdf.r2Key);
			if (!file) {
				problem ??= PDF_MISSING;
				continue;
			}
			let converted: string | null;
			try {
				converted = await pdfToText(ai, {
					name: pdf.filename,
					bytes: await file.arrayBuffer()
				});
			} catch (e) {
				if (isQuotaError(e)) throw new QuotaError();
				if (email.attempts < MAX_TRIES) throw e;
				logFailure("An order email's PDF could not be converted.", e);
				problem ??= PDF_FAILED;
				continue;
			}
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

/** The AI's limit is used up: nothing is wrong with the email, and the next one would fail too. */
class QuotaError extends Error {
	constructor() {
		super("The AI has reached its usage limit.");
		this.name = "QuotaError";
	}
}

/** What the AI makes of an email, under its vendor's name; `type` is what a person said it is. */
async function askAi(deps: SyncDeps, ai: Ai, email: Email, type?: KnownType) {
	const { db, env } = deps;
	const { texts, problem } = await readPdfs(deps, ai, email);
	if (!email.bodyText.trim() && !texts.length) return { failed: problem ?? NO_TEXT };

	const vendors = await db.select().from(orderVendors);
	const sender = senderVendor(email, vendors);
	let vendor = sender;

	const read = async (instructions: string) => {
		const answer = await readEmail(
			ai,
			{
				subject: email.subject,
				from: email.fromAddress,
				body: email.bodyText,
				attachments: texts,
				instructions,
				type
			},
			{ model: env.ORDERS_AI_MODEL }
		);
		if (answer.ok) return answer.readings;
		if (answer.kind === "quota") throw new QuotaError();
		if (answer.kind === "temporary") throw new Error("The AI could not be reached.");
		return null;
	};

	const used = vendor?.instructions.trim() ?? "";
	let readings = await read(used);
	if (readings && !sender) {
		vendor = namedVendor(readings, vendors);
		if (vendor?.instructions.trim()) readings = (await read(vendor.instructions)) ?? readings;
	}
	if (!readings) return { failed: { ...NO_SENSE, vendorId: vendor?.id } };
	if (problem && readings.every((r) => r.type === "none")) {
		return { failed: { ...problem, vendorId: vendor?.id } };
	}

	const lost = problem && problem !== SCAN ? problem : null;
	return {
		...settleVendor(readings, sender, vendors),
		vendor,
		/** Set when a file couldn't be used, with the `note` that says so. */
		lost,
		note: !lost ? "" : lost === TOO_LARGE ? WITHOUT_FILE : BODY_ONLY
	};
}

/** Reads a claimed email and applies it. Throws for a temporary failure; null when the claim was lost. */
async function readClaimed(
	deps: SyncDeps,
	ai: Ai,
	email: Email,
	renewClaim: () => Promise<boolean>
): Promise<Outcome | null> {
	const { db } = deps;
	const answer = await askAi(deps, ai, email);
	if (answer.failed) return answer.failed;
	const { readings, vendor, lost, note } = answer;

	const held = (doubt: Doubt): Outcome => ({
		...doubt,
		reason: lost ? `${doubt.reason} ${note}` : doubt.reason,
		readings,
		vendorId: vendor?.id
	});
	const doubt = answer.doubt ?? (await findDoubt(db, readings, localDate(email.receivedAt)));
	if (doubt) return held(doubt);
	if (lost) {
		return {
			status: "Needs review",
			reason: note,
			result: lost.result,
			readings,
			vendorId: vendor?.id
		};
	}

	// Another run may have taken over while the AI was answering.
	if (!(await renewClaim())) return null;
	const from = { id: email.id, fromAddress: await vendorSender(db, email) };
	// Before the readings are stored: the old ones tell it what changed.
	const applied = await applyReadings(db, from, readings, "fill");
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
	return (await claimAndRead(deps, emailId)).status;
}

type Processed = { status: EmailStatus | null; quota: boolean };

async function claimAndRead(deps: SyncDeps, emailId: string): Promise<Processed> {
	const { db } = deps;
	if (!deps.env.AI) return { status: null, quota: false };
	const ai = withAiTimeout(deps.env.AI);

	let claimedAt = currentTime(deps);
	// The attempt counts from here: a Worker that is killed gets no chance to count it later.
	const [email] = await db
		.update(orderEmails)
		.set({ claimedAt, attempts: sql`${orderEmails.attempts} + 1` })
		.where(and(eq(orderEmails.id, emailId), eq(orderEmails.status, "New"), claimIsFree(claimedAt)))
		.returning();
	if (!email) return { status: null, quota: false };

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
	const finish = async (outcome: Outcome): Promise<Processed> => {
		const { status, reason, result, readings, vendorId } = outcome;
		const rows = await db
			.update(orderEmails)
			.set({
				status,
				reason,
				result,
				...(readings ? { readings, aiReadings: readings } : {}),
				...(vendorId ? { vendorId } : {}),
				claimedAt: null,
				version: sql`${orderEmails.version} + 1`
			})
			.where(heldSince(emailId, claimedAt))
			.returning({ id: orderEmails.id });
		return { status: rows.length ? status : null, quota: false };
	};

	if (email.attempts > MAX_TRIES) return finish(GAVE_UP);
	try {
		const outcome = await readClaimed(deps, ai, email, renewClaim);
		return outcome ? await finish(outcome) : { status: null, quota: false };
	} catch (e) {
		logFailure("An order email could not be read yet.", e);
		const quota = e instanceof QuotaError;
		if (!quota && email.attempts >= MAX_TRIES) return finish(GAVE_UP);
		const released = await db
			.update(orderEmails)
			.set({
				claimedAt: null,
				...(quota ? { attempts: sql`${orderEmails.attempts} - 1` } : {})
			})
			.where(heldSince(emailId, claimedAt))
			.returning({ id: orderEmails.id });
		return { status: released.length ? "New" : null, quota };
	}
}

export type Reread =
	{ ok: true; readings: Reading[]; note: string } | { ok: false; status: number; message: string };

/**
 * Reads an email again as the type an admin chose. Stores nothing: the admin checks the readings and
 * saves them like typed ones, which also corrects what the first reading did to orders.
 */
export async function rereadEmail(
	deps: SyncDeps,
	emailId: string,
	type: KnownType
): Promise<Reread> {
	const refuse = (status: number, message: string): Reread => ({ ok: false, status, message });
	const { db, env } = deps;
	const [email] = await db.select().from(orderEmails).where(eq(orderEmails.id, emailId)).limit(1);
	if (!email) return refuse(404, "This email no longer exists.");
	if (!env.AI) return refuse(503, "The AI that reads emails isn’t set up.");
	try {
		// As on the last try, so a PDF that can't be converted leaves the email's own text.
		const lastTry = { ...email, attempts: MAX_TRIES };
		const answer = await askAi(deps, withAiTimeout(env.AI), lastTry, type);
		if (answer.failed) return refuse(422, answer.failed.reason);
		const { readings, doubt, note } = answer;
		if (readings.every((r) => r.type === "none")) {
			const what = type === "order" ? "order" : "shipping";
			return refuse(422, `The app found no ${what} details in this email. Enter them by hand.`);
		}
		return { ok: true, readings, note: [doubt?.reason, note].filter(Boolean).join(" ") };
	} catch (e) {
		logFailure("An order email could not be read again.", e);
		return refuse(
			503,
			e instanceof QuotaError
				? "The AI has reached its usage limit. Try again later."
				: "The AI couldn’t read this email right now. Try again in a minute."
		);
	}
}

/** Reads waiting emails: those with fewer failed attempts first, then the oldest. */
async function readWaiting(deps: SyncDeps) {
	const { db, maxRead = 10 } = deps;
	const next = await db
		.select({ id: orderEmails.id })
		.from(orderEmails)
		.where(and(eq(orderEmails.status, "New"), claimIsFree(currentTime(deps))))
		.orderBy(asc(orderEmails.attempts), asc(orderEmails.receivedAt))
		.limit(maxRead);
	const stopAt = currentTime(deps).getTime() + STAGE_MS;
	const done = { read: 0, failed: 0, quota: false };
	for (const { id } of next) {
		if (currentTime(deps).getTime() >= stopAt) break;
		try {
			const { status, quota } = await claimAndRead(deps, id);
			if (quota) {
				done.quota = true;
				break;
			}
			if (status === "New") done.failed++;
			else if (status) done.read++;
		} catch (e) {
			done.failed++;
			logFailure("An order email could not be processed.", e);
		}
	}
	return done;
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
		if (env.AI) {
			const done = await readWaiting(deps);
			read = done.read;
			if (done.quota) {
				problems.push("The AI has reached its usage limit. The app will read the rest later.");
			} else if (done.failed && !read) {
				problems.push("The AI couldn’t read any emails this time. The app will try again.");
			}
		}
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
