import { and, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	orderEmailAttachments,
	orderEmailLinks,
	orderEmails,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import {
	combineReadings,
	compareReading,
	pairItems,
	type Change,
	type OrderSnapshot
} from "$lib/orders/compare";
import { formatCents, localDate } from "$lib/orders/format";
import { toDraft, visibleDraft, type DoneStatus } from "$lib/orders/review";
import { orderKey } from "$lib/orders/text";
import type { EmailStatus, Reading } from "$lib/orders/types";
import {
	applyReadings,
	findDoubt,
	keepOrders,
	type Applied,
	type Confirmed,
	type Conflict
} from "./apply";
import { inChunks } from "./batch";
import { needsOrder, settleVendor } from "./doubts";
import { emailsOf } from "./parcels";
import { findOrder, loadOrder, vendorOf, type OrderWithParts } from "./store";
import { emailsOfVendor } from "./vendors";
import {
	BODY_ONLY,
	CLAIM_MS,
	claimIsFree,
	senderVendor,
	TO_REVIEW,
	vendorSender,
	WITHOUT_FILE
} from "./waiting";
import { cleanNumber, hasNumber } from "./wording";

export type { Conflict } from "./apply";
type Email = typeof orderEmails.$inferSelect;

const WAITING: string[] = ["New", ...TO_REVIEW];
const DONE_SHOWN = 100;

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export type EmailRow = {
	id: string;
	/** New York day, YYYY-MM-DD. */
	day: string;
	from: string;
	subject: string;
	status: EmailStatus;
	result: string;
};

const rowColumns = {
	id: orderEmails.id,
	receivedAt: orderEmails.receivedAt,
	from: orderEmails.fromAddress,
	subject: orderEmails.subject,
	status: orderEmails.status,
	result: orderEmails.result
};
const toRow = ({
	receivedAt,
	status,
	...row
}: Omit<EmailRow, "day" | "status"> & { receivedAt: Date; status: string }): EmailRow => ({
	...row,
	status: status as EmailStatus,
	day: localDate(receivedAt)
});

/**
 * Every email that waits, and the latest finished ones; `older` adds the rest of those. With a
 * `status`, only the finished emails that have it.
 */
export async function loadEmails(
	db: DbInstance,
	{
		older = false,
		vendorId,
		status
	}: { older?: boolean; vendorId?: string; status?: DoneStatus } = {}
): Promise<{ toReview: EmailRow[]; unread: EmailRow[]; done: EmailRow[]; hasOlder: boolean }> {
	const ofVendor = vendorId === undefined ? undefined : await emailsOfVendor(db, vendorId);
	const newestFirst = [desc(orderEmails.receivedAt), desc(orderEmails.id)];
	const waiting = status
		? []
		: await db
				.select(rowColumns)
				.from(orderEmails)
				.where(and(inArray(orderEmails.status, WAITING), ofVendor))
				.orderBy(...newestFirst);
	const finished = db
		.select(rowColumns)
		.from(orderEmails)
		.where(
			and(
				status ? eq(orderEmails.status, status) : notInArray(orderEmails.status, WAITING),
				ofVendor
			)
		)
		.orderBy(...newestFirst);
	const done = older ? await finished : await finished.limit(DONE_SHOWN + 1);
	return {
		toReview: waiting.filter((e) => e.status !== "New").map(toRow),
		unread: waiting.filter((e) => e.status === "New").map(toRow),
		done: (older ? done : done.slice(0, DONE_SHOWN)).map(toRow),
		hasOlder: !older && done.length > DONE_SHOWN
	};
}

// ---------------------------------------------------------------------------
// What saving readings would change on orders
// ---------------------------------------------------------------------------

/** `reading` is what all of `parts`, the email's readings about this order, say together. */
type Target = { order: OrderWithParts; reading: Reading; parts: Reading[] };

const NOT_IN_EMAIL = "Not in this email";

/** Also what a save would blank: it replaces the items of an order the admin was shown. */
function changesTo(order: OrderSnapshot, reading: Reading): Change[] {
	const changes = compareReading(order, reading);
	if (reading.type !== "order") return changes;
	if (!reading.items.length) {
		const gone = order.items.map((i) => ({
			field: i.name,
			now: String(i.qty ?? 1),
			next: NOT_IN_EMAIL
		}));
		return [...gone, ...changes];
	}
	const blanked = pairItems(order.items, reading.items).flatMap(([i, j]) => {
		const { name, unitCents } = order.items[i];
		if (unitCents === null || reading.items[j].unitCents !== null) return [];
		return [{ field: `Price of ${name}`, now: formatCents(unitCents), next: NOT_IN_EMAIL }];
	});
	return [...changes, ...blanked];
}

/** The orders this email's details went into. */
async function loadOwn(db: DbInstance, emailId: string): Promise<OrderWithParts[]> {
	const links = await db
		.select({ orderId: orderEmailLinks.orderId })
		.from(orderEmailLinks)
		.where(and(eq(orderEmailLinks.emailId, emailId), eq(orderEmailLinks.applied, true)));
	const own: OrderWithParts[] = [];
	for (const { orderId } of links) {
		const order = await loadOrder(db, orderId);
		if (order) own.push(order);
	}
	return own;
}

/** The orders these readings lead to; readings about the same order count as one. */
async function findTargets(
	db: DbInstance,
	email: Pick<Email, "id" | "receivedAt">,
	readings: Reading[],
	own: OrderWithParts[]
): Promise<Map<string, Target>> {
	const targets = new Map<string, Target>();
	const newNumbers: Reading[] = [];
	const closest = (reading: Reading, fits: (order: OrderWithParts) => boolean) =>
		own
			.filter((o) => !targets.has(o.id) && fits(o))
			.map((o) => ({ o, n: compareReading(o, reading).length }))
			.sort((a, b) => a.n - b.n)[0]?.o ?? null;
	for (const reading of readings) {
		if (reading.type === "none") continue;
		let order = await findOrder(db, reading, localDate(email.receivedAt));
		// Without a number on both sides, only this email's own link leads to the order.
		order ??= closest(
			reading,
			(o) => !(hasNumber(reading.orderNumber) && hasNumber(o.orderNumber))
		);
		if (!order) {
			newNumbers.push(reading);
			continue;
		}
		const first = targets.get(order.id);
		targets.set(order.id, {
			order,
			reading: first ? combineReadings(first.reading, reading) : reading,
			parts: [...(first?.parts ?? []), reading]
		});
	}
	// Correcting the number renames the email's order, unless other emails hold on to it.
	for (const reading of newNumbers) {
		const order = needsOrder(reading) ? null : closest(reading, () => true);
		if (order && !(await emailsOf(db, order.id, email.id)).applied) {
			targets.set(order.id, { order, reading, parts: [reading] });
		}
	}
	return targets;
}

type Comparison = {
	conflicts: Conflict[];
	/** Every order the readings lead to, by id. */
	targets: Map<string, Target>;
	/** The readings that are not about an order in conflict. */
	others: Reading[];
};

/**
 * What storing `readings` would change on orders whose values the admin can't have seen in the
 * form: the form starts from what the email says, so that is every order which says otherwise now,
 * whoever changed it. Compared with the orders as they are at this moment.
 */
async function compareOrders(
	db: DbInstance,
	email: Pick<Email, "id" | "readings" | "receivedAt">,
	readings: Reading[]
): Promise<Comparison> {
	const own = await loadOwn(db, email.id);
	const before = await findTargets(db, email, email.readings, own);
	const targets = await findTargets(db, email, readings, own);
	const conflicts: Conflict[] = [];
	for (const { order, reading } of targets.values()) {
		const shown = before.get(order.id);
		const isOwn = own.some((o) => o.id === order.id);
		if (isOwn && shown && !changesTo(order, shown.reading).length) continue;
		// An order that neither this email nor its form led to keeps what a save leaves blank.
		const changes = (isOwn || shown ? changesTo : compareReading)(order, reading);
		if (!changes.length) continue;
		conflicts.push({
			orderId: order.id,
			orderNumber: order.orderNumber,
			version: order.version,
			changes
		});
	}
	const shown = conflicts.flatMap((c) => targets.get(c.orderId)!.parts);
	return {
		conflicts,
		targets,
		others: readings.filter((r) => r.type !== "none" && !shown.includes(r))
	};
}

const allConfirmed = (conflicts: Conflict[], confirmed: Confirmed[]) =>
	conflicts.every((c) => confirmed.some((k) => k.orderId === c.orderId && k.version === c.version));

// ---------------------------------------------------------------------------
// One email
// ---------------------------------------------------------------------------

const isHeld = (email: Pick<Email, "claimedAt">) =>
	!!email.claimedAt && email.claimedAt.getTime() >= Date.now() - CLAIM_MS;

const keysOf = (readings: Reading[]) =>
	readings.flatMap((r) => {
		const key = r.type === "none" ? null : orderKey(vendorOf(r), r.orderNumber);
		return key ? [key] : [];
	});

/** Other emails linked to the same orders, or waiting with the same vendor and order number. */
async function loadRelated(db: DbInstance, email: Email) {
	const keys = [...new Set(keysOf(email.readings))];
	const found = new Map<string, string | null>();
	const linked = await db
		.select({ id: orders.id, number: orders.orderNumber })
		.from(orderEmailLinks)
		.innerJoin(orders, eq(orderEmailLinks.orderId, orders.id))
		.where(eq(orderEmailLinks.emailId, email.id));
	for (const order of linked) found.set(order.id, order.number);
	for (const chunk of inChunks(keys)) {
		const rows = await db
			.select({ id: orders.id, number: orders.orderNumber })
			.from(orders)
			.where(inArray(orders.orderKey, chunk));
		for (const order of rows) found.set(order.id, order.number);
	}

	const related = new Map<string, EmailRow & { at: number }>();
	const add = (row: Parameters<typeof toRow>[0]) =>
		related.set(row.id, { ...toRow(row), at: row.receivedAt.getTime() });
	for (const chunk of inChunks([...found.keys()])) {
		const rows = await db
			.select(rowColumns)
			.from(orderEmailLinks)
			.innerJoin(orderEmails, eq(orderEmailLinks.emailId, orderEmails.id))
			.where(and(inArray(orderEmailLinks.orderId, chunk), ne(orderEmails.id, email.id)));
		rows.forEach(add);
	}
	if (keys.length) {
		const rows = await db
			.select({ ...rowColumns, readings: orderEmails.readings })
			.from(orderEmails)
			.where(and(inArray(orderEmails.status, TO_REVIEW), ne(orderEmails.id, email.id)));
		for (const { readings, ...row } of rows) {
			if (keysOf(readings).some((key) => keys.includes(key))) add(row);
		}
	}

	const numbers = new Set(
		found.size
			? found.values()
			: email.readings.filter((r) => r.type !== "none").map((r) => cleanNumber(r.orderNumber))
	);
	const [number] = numbers;
	return {
		title: `Other emails about ${numbers.size > 1 ? "these orders" : number ? `order ${number}` : "this order"}`,
		emails: [...related.values()]
			.sort((a, b) => b.at - a.at)
			.map(({ id, day, subject, result }) => ({ id, day, subject, result }))
	};
}

const named = (reading: Reading) => {
	const number = cleanNumber(reading.orderNumber);
	return number ? `order ${number}` : "an order without a number";
};

export async function loadEmail(db: DbInstance, id: string) {
	const [email] = await db.select().from(orderEmails).where(eq(orderEmails.id, id)).limit(1);
	if (!email) return null;
	const attachments = await db
		.select({
			id: orderEmailAttachments.id,
			filename: orderEmailAttachments.filename,
			contentType: orderEmailAttachments.contentType,
			r2Key: orderEmailAttachments.r2Key
		})
		.from(orderEmailAttachments)
		.where(eq(orderEmailAttachments.emailId, id))
		.orderBy(sql`rowid`);
	// The order may have changed since the email was held, so both are worked out again.
	const waits = TO_REVIEW.includes(email.status);
	let { reason } = email;
	const { conflicts, others } = waits
		? await compareOrders(db, email, email.readings)
		: { conflicts: [], others: [] };
	if (email.status === "Needs review" && email.readings.length) {
		const vendors = await db.select().from(orderVendors);
		const { doubt } = settleVendor(email.readings, senderVendor(email, vendors), vendors);
		const notes = [
			(doubt ?? (await findDoubt(db, email.readings, localDate(email.receivedAt))))?.reason,
			// Nothing here can tell whether the file was checked.
			...[BODY_ONLY, WITHOUT_FILE].filter((note) => email.reason.includes(note))
		];
		reason = notes.filter(Boolean).join(" ") || "This email can be used now. Save it to finish.";
	}
	return {
		id: email.id,
		gmailId: email.gmailId,
		from: email.fromAddress,
		subject: email.subject,
		day: localDate(email.receivedAt),
		body: email.bodyText,
		status: email.status as EmailStatus,
		reason,
		version: email.version,
		beingRead: email.status === "New" && isHeld(email),
		drafts: email.readings.map(toDraft),
		conflicts,
		/** Orders that come with the ones in conflict, such as "order S-2". */
		others: conflicts.length ? [...new Set(others.map(named))] : [],
		related: await loadRelated(db, email),
		attachments
	};
}
export type EmailDetail = NonNullable<Awaited<ReturnType<typeof loadEmail>>>;
/** The email as its page shows it. */
export type EmailView = Omit<EmailDetail, "gmailId" | "attachments"> & {
	files: { id: string; filename: string; isPdf: boolean; missing: boolean }[];
	/** Only for admins, who can open the mailbox. */
	gmailUrl: string | null;
};

/** For the "Instructions for …" links. */
export const loadVendorNames = (db: DbInstance) =>
	db.select({ id: orderVendors.id, name: orderVendors.name }).from(orderVendors);

/** The attachment, only when it belongs to this email. */
export async function findAttachment(db: DbInstance, emailId: string, attachmentId: string) {
	const [row] = await db
		.select()
		.from(orderEmailAttachments)
		.where(
			and(eq(orderEmailAttachments.id, attachmentId), eq(orderEmailAttachments.emailId, emailId))
		)
		.limit(1);
	return row ?? null;
}

// ---------------------------------------------------------------------------
// An admin's decision
// ---------------------------------------------------------------------------

export type ReviewRequest = {
	emailId: string;
	/** The email's version when the admin opened it. */
	version: number;
	/** The admin's display name; the order history compares it. */
	admin: string;
	/** Orders whose differences the admin was shown, as they were then. */
	confirmed?: Confirmed[];
};
export type ReviewResult =
	| { ok: true; status: EmailStatus; result: string }
	| { ok: false; status: 400 | 404 | 409; message: string; conflicts?: Conflict[] };
type Refusal = Extract<ReviewResult, { ok: false }>;
type Finished = {
	ok: true;
	status: EmailStatus;
	result: string;
	/** Left out when there was nothing to store. */
	store?: { readings: Reading[]; orderIds: string[] };
};

const refuse = (status: Refusal["status"], message: string): Refusal => ({
	ok: false,
	status,
	message
});
const STALE = refuse(409, "Someone else just changed this email. Reload to see it.");
const BEING_SAVED = refuse(409, "This email is being saved right now. Try again in a moment.");
const differs = (conflicts: Conflict[]): Refusal => ({
	...refuse(409, "Check what would change on the order first."),
	conflicts
});

/**
 * Holds the email while `work` changes orders, so no other admin and no sync can apply it too. It
 * is marked as done only after that worked; otherwise it is let go, just as it was.
 */
async function whileHeld(
	db: DbInstance,
	{ emailId, version, admin }: ReviewRequest,
	work: (email: Email) => Promise<Finished | Refusal>
): Promise<ReviewResult> {
	const claimedAt = new Date();
	const [email] = await db
		.update(orderEmails)
		.set({ claimedAt })
		.where(
			and(eq(orderEmails.id, emailId), eq(orderEmails.version, version), claimIsFree(claimedAt))
		)
		.returning();
	if (!email) {
		const [now] = await db.select().from(orderEmails).where(eq(orderEmails.id, emailId)).limit(1);
		if (!now) return refuse(404, "This email no longer exists.");
		if (now.version === version && now.status === "New") {
			return refuse(409, "The app is reading this email right now. Try again in a minute.");
		}
		return now.version === version ? BEING_SAVED : STALE;
	}

	const held = and(
		eq(orderEmails.id, emailId),
		eq(orderEmails.version, version),
		eq(orderEmails.claimedAt, claimedAt)
	);
	let finished = false;
	try {
		const done = await work(email);
		if (!done.ok || !done.store) return done;
		const { status, result, store } = done;
		const [order] = store.orderIds.length
			? await db
					.select({ vendorId: orders.vendorId })
					.from(orders)
					.where(eq(orders.id, store.orderIds[0]))
			: [];
		const rows = await db
			.update(orderEmails)
			.set({
				status,
				result,
				reason: "",
				readings: store.readings.map((r) => ({
					...r,
					items: r.items.map((i) => ({ ...i, flag: "" }))
				})),
				reviewedBy: admin,
				reviewedAt: new Date(),
				...(order ? { vendorId: order.vendorId } : {}),
				claimedAt: null,
				version: sql`${orderEmails.version} + 1`
			})
			.where(held)
			.returning({ id: orderEmails.id });
		finished = rows.length > 0;
		return finished ? { ok: true, status, result } : STALE;
	} finally {
		if (!finished) await db.update(orderEmails).set({ claimedAt: null }).where(held);
	}
}

/** What the form shows of these readings, to tell whether the admin changed anything. */
const asShown = (readings: Reading[]) =>
	JSON.stringify(
		readings.map((r) =>
			visibleDraft(toDraft({ ...r, items: r.items.map((i) => ({ ...i, flag: "" })) }))
		)
	);

/**
 * Brings the orders in line with the readings once the admin agreed to every difference. An order
 * that changes while this runs is compared again, so nothing is replaced unseen.
 */
async function applyCompared(
	db: DbInstance,
	email: Email,
	readings: Reading[],
	confirmed: Confirmed[]
): Promise<{ ok: true; applied: Applied } | Refusal> {
	const sender = { id: email.id, fromAddress: await vendorSender(db, email) };
	for (let attempt = 0; attempt < 3; attempt++) {
		const { conflicts, targets } = await compareOrders(db, email, readings);
		if (!allConfirmed(conflicts, confirmed)) return differs(conflicts);
		const compared = [...targets.values()].map(({ order }) => ({
			orderId: order.id,
			version: order.version
		}));
		const applied = await applyReadings(db, sender, readings, "replace", { confirmed, compared });
		if (!applied.conflicts?.length) return { ok: true, applied };
		if (!applied.moved) return differs(applied.conflicts);
	}
	return refuse(409, "The order keeps changing right now. Try again in a moment.");
}

/** Stores what the admin typed as what the email says, and brings the orders in line with it. */
export async function saveReview(
	db: DbInstance,
	request: ReviewRequest & { readings: Reading[] }
): Promise<ReviewResult> {
	const { readings, confirmed = [] } = request;
	return whileHeld(db, request, async (email) => {
		const { conflicts } = await compareOrders(db, email, readings);
		if (!allConfirmed(conflicts, confirmed)) return differs(conflicts);

		const changed = asShown(readings) !== asShown(email.readings);
		const waited = WAITING.includes(email.status);
		if (!changed && !waited && !conflicts.length) {
			return { ok: true, status: email.status as EmailStatus, result: email.result };
		}
		const own = await loadOwn(db, email.id);
		for (const reading of readings.filter(needsOrder)) {
			if (!(await findTargets(db, email, [reading], own)).size) {
				return refuse(400, "Enter the vendor and the order number this shipping update is for.");
			}
		}

		// Before the readings are stored: the old ones tell what was corrected.
		const done = await applyCompared(db, email, readings, confirmed);
		if (!done.ok) return done;
		const { applied } = done;
		const isNone = readings.every((r) => r.type === "none");
		return {
			ok: true,
			status: isNone ? "Not an order" : changed || waited ? "Corrected" : "Reviewed",
			result: applied.result,
			store: { readings, orderIds: applied.orderIds }
		};
	});
}

const OTHER_UNCLEAR = refuse(
	409,
	"This email also has another order that needs a look. Choose “Edit by hand”."
);
const NOTHING_READ = refuse(400, "There is nothing to use yet. Enter the order by hand.");

/**
 * The orders in an email that the admin was not shown the details of, under their sender's name; null
 * when one of them needs a look first.
 */
async function clearOthers(db: DbInstance, email: Email, others: Reading[]) {
	const vendors = await db.select().from(orderVendors);
	const { readings, doubt } = settleVendor(others, senderVendor(email, vendors), vendors);
	return doubt || (await findDoubt(db, readings, localDate(email.receivedAt))) ? null : readings;
}

/** `readings` with `others` replaced by `settled`, in the same order. */
const withSettled = (readings: Reading[], others: Reading[], settled: Reading[]) =>
	readings.map((r) => settled[others.indexOf(r)] ?? r);

/** Uses the email as it was read, also where the order says something else. */
export async function updateFromEmail(
	db: DbInstance,
	request: ReviewRequest
): Promise<ReviewResult> {
	const { confirmed = [] } = request;
	return whileHeld(db, request, async (email) => {
		const { readings } = email;
		if (!readings.some((r) => r.type !== "none")) return NOTHING_READ;
		if (readings.some((r) => r.type === "order" && r.items.some((i) => i.qty === null))) {
			return refuse(
				400,
				"Some quantities weren’t clear. Choose “Edit by hand” to enter them first."
			);
		}
		const { conflicts, others } = await compareOrders(db, email, readings);
		if (!allConfirmed(conflicts, confirmed)) return differs(conflicts);
		// The admin was shown the orders in conflict, not what is wrong with the others.
		const settled = await clearOthers(db, email, others);
		if (!settled) return OTHER_UNCLEAR;
		const used = withSettled(readings, others, settled);
		const done = await applyCompared(db, email, used, confirmed);
		if (!done.ok) return done;
		return {
			ok: true,
			status: "Reviewed",
			result: done.applied.result,
			store: { readings: used, orderIds: done.applied.orderIds }
		};
	});
}

/** Leaves the orders this email disagrees with alone. Its other orders are used as they were read. */
export async function keepAsIs(db: DbInstance, request: ReviewRequest): Promise<ReviewResult> {
	return whileHeld(db, request, async (email) => {
		const { readings } = email;
		const { conflicts, targets, others } = await compareOrders(db, email, readings);
		if (!conflicts.length && !others.length) return NOTHING_READ;
		const settled = await clearOthers(db, email, others);
		if (!settled) return OTHER_UNCLEAR;
		const done: Applied[] = [];
		if (others.length) {
			const sender = { id: email.id, fromAddress: await vendorSender(db, email) };
			const applied = await applyReadings(db, sender, settled, "fill");
			if (applied.doubt) return OTHER_UNCLEAR;
			done.push(applied);
		}
		const kept = conflicts.map((c) => targets.get(c.orderId)!.order);
		if (kept.length) done.unshift(await keepOrders(db, email.id, kept));
		return {
			ok: true,
			status: "Reviewed",
			result: done.map((d) => d.result).join(". "),
			store: {
				readings: withSettled(readings, others, settled),
				orderIds: done.flatMap((d) => d.orderIds)
			}
		};
	});
}
