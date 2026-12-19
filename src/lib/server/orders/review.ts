import { and, desc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	orderEmailAttachments,
	orderEmailLinks,
	orderEmails,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import {
	compareItems,
	compareReading,
	pairItems,
	type Change,
	type OrderSnapshot
} from "$lib/orders/compare";
import { formatCents, localDate } from "$lib/orders/format";
import { toDraft, visibleDraft } from "$lib/orders/review";
import { orderKey } from "$lib/orders/text";
import type { EmailStatus, Reading } from "$lib/orders/types";
import { applyReadings, findDoubt, keepOrder, type Confirmed, type Conflict } from "./apply";
import { inChunks } from "./batch";
import { needsOrder } from "./doubts";
import { getConnection } from "./gmail";
import { findOrder, loadOrder, vendorOf, type OrderWithParts } from "./store";
import { forwardedSender } from "./vendorMatch";
import { cleanNumber, hasNumber } from "./wording";

export type { Conflict } from "./apply";
type Email = typeof orderEmails.$inferSelect;

const TO_REVIEW: string[] = ["Needs review", "Couldn’t read"] satisfies EmailStatus[];
const WAITING: string[] = ["New", ...TO_REVIEW];
const DONE_SHOWN = 100;
/** As long as the sync holds an email it is reading. */
const CLAIM_MS = 10 * 60_000;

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

/** Every email that waits, and the latest finished ones; `older` adds the rest of those. */
export async function loadEmails(
	db: DbInstance,
	{ older = false }: { older?: boolean } = {}
): Promise<{ toReview: EmailRow[]; unread: EmailRow[]; done: EmailRow[]; hasOlder: boolean }> {
	const newestFirst = [desc(orderEmails.receivedAt), desc(orderEmails.id)];
	const waiting = await db
		.select(rowColumns)
		.from(orderEmails)
		.where(inArray(orderEmails.status, WAITING))
		.orderBy(...newestFirst);
	const finished = db
		.select(rowColumns)
		.from(orderEmails)
		.where(notInArray(orderEmails.status, WAITING))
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

type Target = { order: OrderWithParts; reading: Reading };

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
	readings: Reading[],
	own: OrderWithParts[]
): Promise<Map<string, Target>> {
	const targets = new Map<string, Target>();
	for (const reading of readings) {
		if (reading.type === "none") continue;
		let order = await findOrder(db, reading);
		// Without a number on both sides, only this email's own link leads to the order.
		order ??=
			own
				.filter(
					(o) => !targets.has(o.id) && !(hasNumber(reading.orderNumber) && hasNumber(o.orderNumber))
				)
				.map((o) => ({ o, n: compareReading(o, reading).length }))
				.sort((a, b) => a.n - b.n)[0]?.o ?? null;
		if (!order) continue;
		const first = targets.get(order.id)?.reading;
		if (!first) targets.set(order.id, { order, reading });
		else {
			const [known, next] = first.type === "order" ? [first, reading] : [reading, first];
			const more =
				!known.items.length || compareItems(known.items, next.items).length ? next.items : [];
			targets.set(order.id, { order, reading: { ...known, items: [...known.items, ...more] } });
		}
	}
	return targets;
}

/**
 * What storing `readings` would change on orders whose values the admin can't have seen in the
 * form: the form starts from what the email says, so that is every order which says otherwise now,
 * whoever changed it. Compared with the orders as they are at this moment.
 */
async function findConflicts(
	db: DbInstance,
	email: Pick<Email, "id" | "readings">,
	readings: Reading[]
): Promise<Conflict[]> {
	const own = await loadOwn(db, email.id);
	const before = await findTargets(db, email.readings, own);
	const conflicts: Conflict[] = [];
	for (const { order, reading } of (await findTargets(db, readings, own)).values()) {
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
	return conflicts;
}

const unconfirmed = (conflicts: Conflict[], confirmed: Confirmed[]) =>
	conflicts.filter(
		(c) => !confirmed.some((k) => k.orderId === c.orderId && k.version === c.version)
	);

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
	if (email.status === "Needs review" && email.readings.length) {
		reason =
			(await findDoubt(db, email.readings))?.reason ??
			"This email can be used now. Save it to finish.";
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
		conflicts: waits ? await findConflicts(db, email, email.readings) : [],
		related: await loadRelated(db, email),
		attachments
	};
}
export type EmailDetail = NonNullable<Awaited<ReturnType<typeof loadEmail>>>;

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
			and(
				eq(orderEmails.id, emailId),
				eq(orderEmails.version, version),
				or(
					isNull(orderEmails.claimedAt),
					lt(orderEmails.claimedAt, new Date(claimedAt.getTime() - CLAIM_MS))
				)
			)
		)
		.returning();
	if (!email) {
		const [now] = await db.select().from(orderEmails).where(eq(orderEmails.id, emailId)).limit(1);
		if (!now) return refuse(404, "This email no longer exists.");
		if (now.version === version && now.status === "New") {
			return refuse(409, "The app is reading this email right now. Try again in a minute.");
		}
		return STALE;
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

/** The sender to learn a new vendor's domain from: never the team's own. */
async function senderOf(db: DbInstance, email: Email): Promise<string> {
	const address = forwardedSender(email.bodyText) ?? email.fromAddress;
	const domain = (a: string | undefined) => a?.split("@")[1]?.toLowerCase();
	const own = domain((await getConnection(db))?.email);
	return own && domain(address) === own ? "" : address;
}

/** What the form shows of these readings, to tell whether the admin changed anything. */
const asShown = (readings: Reading[]) =>
	JSON.stringify(
		readings.map((r) =>
			visibleDraft(toDraft({ ...r, items: r.items.map((i) => ({ ...i, flag: "" })) }))
		)
	);

/** Stores what the admin typed as what the email says, and brings the orders in line with it. */
export async function saveReview(
	db: DbInstance,
	request: ReviewRequest & { readings: Reading[] }
): Promise<ReviewResult> {
	const { readings, confirmed = [] } = request;
	return whileHeld(db, request, async (email) => {
		const all = await findConflicts(db, email, readings);
		const conflicts = unconfirmed(all, confirmed);
		if (conflicts.length) return differs(conflicts);

		const changed = asShown(readings) !== asShown(email.readings);
		const waited = WAITING.includes(email.status);
		if (!changed && !waited && !all.length) {
			return { ok: true, status: email.status as EmailStatus, result: email.result };
		}
		const own = await loadOwn(db, email.id);
		for (const reading of readings.filter(needsOrder)) {
			if (!(await findTargets(db, [reading], own)).size) {
				return refuse(400, "Enter the vendor and the order number this shipping update is for.");
			}
		}

		// Before the readings are stored: the old ones tell what was corrected.
		const sender = { id: email.id, fromAddress: await senderOf(db, email) };
		const applied = await applyReadings(db, sender, readings, "replace", { confirmed });
		if (applied.conflicts?.length) return differs(applied.conflicts);
		const isNone = readings.every((r) => r.type === "none");
		return {
			ok: true,
			status: isNone ? "Not an order" : changed || waited ? "Corrected" : "Reviewed",
			result: applied.result,
			store: { readings, orderIds: applied.orderIds }
		};
	});
}

const NOTHING_READ = refuse(400, "There is nothing to use yet. Enter the order by hand.");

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
		const conflicts = unconfirmed(await findConflicts(db, email, readings), confirmed);
		if (conflicts.length) return differs(conflicts);
		const sender = { id: email.id, fromAddress: await senderOf(db, email) };
		const applied = await applyReadings(db, sender, readings, "replace", { confirmed });
		if (applied.conflicts?.length) return differs(applied.conflicts);
		return {
			ok: true,
			status: "Reviewed",
			result: applied.result,
			store: { readings, orderIds: applied.orderIds }
		};
	});
}

/** Leaves the orders this email disagrees with alone. An order it has that is new is still made. */
export async function keepAsIs(db: DbInstance, request: ReviewRequest): Promise<ReviewResult> {
	return whileHeld(db, request, async (email) => {
		const known: Reading[] = [];
		const fresh: Reading[] = [];
		for (const reading of email.readings) {
			if (reading.type === "none") continue;
			((await findOrder(db, reading)) ? known : fresh).push(reading);
		}
		if (!known.length) return NOTHING_READ;
		const results: string[] = [];
		const orderIds: string[] = [];
		if (fresh.length) {
			const unclear = refuse(
				409,
				"This email also has another order that needs a look. Choose “Edit by hand”."
			);
			if (await findDoubt(db, fresh)) return unclear;
			const sender = { id: email.id, fromAddress: await senderOf(db, email) };
			const applied = await applyReadings(db, sender, fresh, "fill");
			if (applied.doubt) return unclear;
			results.push(applied.result);
			orderIds.push(...applied.orderIds);
		}
		const kept = await keepOrder(db, email.id, known);
		return {
			ok: true,
			status: "Reviewed",
			result: [kept.result, ...results].join(". "),
			store: { readings: email.readings, orderIds: [...kept.orderIds, ...orderIds] }
		};
	});
}
