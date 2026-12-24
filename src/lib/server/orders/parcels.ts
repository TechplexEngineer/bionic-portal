import { and, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	orderEmailLinks,
	orderEmails,
	orderItems,
	orderParcels,
	orders,
	partRequests
} from "$lib/server/db/schema";
import { combineReadings, MONEY_FIELDS } from "$lib/orders/compare";
import { compactKey } from "$lib/orders/text";
import type { OrderStatus, Reading } from "$lib/orders/types";
import { inChunks } from "./batch";
import { filledItems, insertItems, itemRows, itemsUnder, sameItems } from "./items";
import type { OrderWithParts } from "./store";
import { wasKept } from "./wording";

type Statement = PromiseLike<unknown>;
type Parcel = OrderWithParts["parcels"][number];

export const parcelKeys = (reading: Reading) =>
	reading.parcels.map((p) => compactKey(p.trackingNumber)).filter(Boolean);

/**
 * The emails on this order, and the tracking numbers they brought. `readings` has one list for
 * each applied email, the most trusted first: what a person decided last, then the latest email.
 */
export async function emailsOf(db: DbInstance, orderId: string, exceptEmailId?: string) {
	const rows = await db
		.select({
			emailId: orderEmailLinks.emailId,
			did: orderEmailLinks.did,
			readings: orderEmails.readings,
			applied: orderEmailLinks.applied,
			status: orderEmails.status,
			receivedAt: orderEmails.receivedAt,
			reviewedAt: orderEmails.reviewedAt
		})
		.from(orderEmailLinks)
		.innerJoin(orderEmails, eq(orderEmailLinks.emailId, orderEmails.id))
		.where(
			and(
				eq(orderEmailLinks.orderId, orderId),
				exceptEmailId ? ne(orderEmailLinks.emailId, exceptEmailId) : undefined
			)
		);
	// When a person chose to use the email for this order; 0 when none did or they kept the order.
	const decided = (r: (typeof rows)[number]) =>
		["Corrected", "Reviewed"].includes(r.status) && !wasKept(r.did)
			? (r.reviewedAt?.getTime() ?? 0)
			: 0;
	const applied = rows
		.filter((r) => r.applied)
		.sort((a, b) => decided(b) - decided(a) || b.receivedAt.getTime() - a.receivedAt.getTime());
	return {
		kept: rows.filter((r) => !r.applied).map(({ emailId, did }) => ({ emailId, did })),
		applied: applied.length,
		readings: applied.map((r) => r.readings.filter((x) => x.type !== "none")),
		tracking: new Set(applied.flatMap((r) => r.readings.flatMap(parcelKeys)))
	};
}

/**
 * Makes the whole batch fail when the order changed since it was loaded: the column can't be null.
 * Goes first in every batch that writes to an order.
 */
export const nextVersion = (loaded: number) =>
	sql`case when ${orders.version} = ${loaded} then ${orders.version} + 1 else null end`;

/** What to change on an order when an email leaves it. */
export type OrderChanges = Partial<typeof orders.$inferInsert>;

export const guard = (
	db: DbInstance,
	order: { id: string; version: number },
	changes: OrderChanges = {}
): Statement =>
	db
		.update(orders)
		.set({ ...changes, version: nextVersion(order.version) })
		.where(eq(orders.id, order.id));

/**
 * Takes this email off an order, and deletes the order when no other email was used for it. Links
 * of emails it was only kept for go with it.
 */
export const unlink = (db: DbInstance, emailId: string, orderId: string): Statement[] => [
	db
		.delete(orderEmailLinks)
		.where(and(eq(orderEmailLinks.emailId, emailId), eq(orderEmailLinks.orderId, orderId))),
	db.delete(orders).where(
		and(
			eq(orders.id, orderId),
			notExists(
				db
					.select({ emailId: orderEmailLinks.emailId })
					.from(orderEmailLinks)
					.where(and(eq(orderEmailLinks.orderId, orderId), eq(orderEmailLinks.applied, true)))
			)
		)
	)
];

/** Part requests matched by hand to a line of a deleted order follow it to the order it became. */
const repointRequests = (db: DbInstance, from: string, to: string): Statement[] => {
	const [old, next] = [`${from}:`, `${to}:`];
	const isGone = notExists(db.select({ id: orders.id }).from(orders).where(eq(orders.id, from)));
	const { confirmedLine, rejectedLines } = partRequests;
	return [
		db
			.update(partRequests)
			.set({ confirmedLine: sql`${next} || substr(${confirmedLine}, ${old.length + 1})` })
			.where(and(isGone, sql`substr(${confirmedLine}, 1, ${old.length}) = ${old}`)),
		db
			.update(partRequests)
			.set({ rejectedLines: sql`replace(${rejectedLines}, ${`"${old}`}, ${`"${next}`})` })
			.where(and(isGone, sql`instr(${rejectedLines}, ${`"${old}`}) > 0`))
	];
};

const deleteParcels = (db: DbInstance, parcels: Parcel[]): Statement[] =>
	inChunks(parcels.map((p) => p.id)).map((ids) =>
		db.delete(orderParcels).where(inArray(orderParcels.id, ids))
	);

/** Parcels on an order that only this email named: `mine` is every tracking number it named. */
const soleParcels = (order: OrderWithParts, mine: Set<string>, others: { tracking: Set<string> }) =>
	order.parcels.filter((p) => mine.has(p.trackingKey) && !others.tracking.has(p.trackingKey));

/** The readings of one email that are about this order; all of them when that can't be told. */
export const readingsAbout = (order: OrderWithParts, readings: Reading[]): Reading[] => {
	const number = compactKey(order.orderNumber ?? "");
	const about = readings.filter((r) => {
		const given = compactKey(r.orderNumber);
		if (given || !number) return given === number;
		return parcelKeys(r).some((key) => order.parcels.some((p) => p.trackingKey === key));
	});
	return about.length ? about : readings;
};

/** The status an order has by its parcels, or by its emails when it has none. */
export const statusFrom = (parcels: { status: string }[], readings: Reading[]): OrderStatus => {
	if (parcels.length) {
		return parcels.every((p) => p.status === "delivered") ? "Delivered" : "Shipped";
	}
	if (readings.some((r) => r.delivered)) return "Delivered";
	return readings.some((r) => r.type === "shipping") ? "Shipped" : "Placed";
};

/**
 * What an order can still claim once an email left it, going by the emails that remain. The one
 * case where a status may go down; an arrival marked by a person stays.
 */
function rebuild(
	db: DbInstance,
	order: OrderWithParts,
	parcels: Parcel[],
	remaining: Reading[][],
	/** What the email that leaves said until now. */
	leaving: Reading[]
): { changes: OrderChanges; statements: Statement[] } {
	const about = remaining.map((r) => readingsAbout(order, r));
	const readings = about.flat();
	const changes: OrderChanges = {};
	const statements: Statement[] = [];

	const status = statusFrom(parcels, readings);
	if (!order.arrivedBy && status !== order.status) changes.status = status;

	const isPo = (r: Reading) => !!r.poNumber && r.poNumber === order.poNumber;
	if (leaving.some(isPo) && !readings.some(isPo)) {
		changes.poNumber = readings.find((r) => r.poNumber)?.poNumber ?? null;
	}

	const receipts = about.flatMap((email) => {
		const parts = email.filter((r) => r.type === "order");
		return parts.length ? [parts.reduce(combineReadings)] : [];
	});
	const wasReceipt = readingsAbout(order, leaving).some((r) => r.type === "order");
	if (!receipts.length || wasReceipt) {
		const orders = readings.filter((r) => r.type === "order");
		for (const [field] of MONEY_FIELDS) {
			const value = orders.find((r) => r[field] !== null)?.[field] ?? null;
			if (value !== order[field]) changes[field] = value;
		}
		if (receipts.length) {
			const date = [...orders, ...readings].find((r) => r.orderDate)?.orderDate ?? null;
			if (date !== order.orderDate) changes.orderDate = date;
		}
		const [first, ...others] = receipts.filter((r) => filledItems(r).length);
		const items = first ? others.reduce((rows, r) => itemsUnder(rows, r), itemRows(first)) : [];
		if (!sameItems(order.items, items)) {
			statements.push(
				db.delete(orderItems).where(eq(orderItems.orderId, order.id)),
				...insertItems(db, order.id, items)
			);
		}
	}
	if (statements.length || Object.keys(changes).length || parcels.length < order.parcels.length) {
		changes.updatedAt = new Date();
	}
	return { changes, statements };
}

/** Takes this email, and what only it brought, off an order it was used for. */
export async function planLeave(
	db: DbInstance,
	order: OrderWithParts,
	emailId: string,
	stored: Reading[]
): Promise<Statement[]> {
	const mine = new Set(stored.flatMap(parcelKeys));
	const others = await emailsOf(db, order.id, emailId);
	const leaving = soleParcels(order, mine, others);
	const kept = order.parcels.filter((p) => !leaving.includes(p));
	const left = rebuild(db, order, kept, others.readings, stored);
	return [
		guard(db, order, left.changes),
		...left.statements,
		...deleteParcels(db, leaving),
		...unlink(db, emailId, order.id)
	];
}

/**
 * Moves this email from one order to another, with its parcels and what is known about them. When
 * no other email was used for the old order everything moves, also the links of emails it was kept
 * for, and the order goes away; otherwise only the parcels this email alone named leave it.
 */
export async function planMove(
	db: DbInstance,
	input: {
		emailId: string;
		from: OrderWithParts;
		orderId: string;
		current: Parcel[];
		/** Tracking numbers this email names now, and all it ever named. */
		named: Set<string>;
		mine: Set<string>;
		/** What this email said until now. */
		stored: Reading[];
	}
): Promise<{
	moving: Parcel[];
	emptied: boolean;
	changes: OrderChanges;
	statements: Statement[];
}> {
	const { emailId, from, orderId, current, named, mine, stored } = input;
	const others = await emailsOf(db, from.id, emailId);
	const emptied = others.applied === 0;
	const leaving = emptied ? from.parcels : soleParcels(from, mine, others);
	// A corrected tracking number takes the place of the one this email brought earlier.
	const moving = leaving.filter(
		(p) =>
			!current.some((q) => q.trackingKey === p.trackingKey) &&
			(!named.size || named.has(p.trackingKey) || !mine.has(p.trackingKey))
	);
	const left = emptied
		? { changes: {}, statements: [] }
		: rebuild(
				db,
				from,
				from.parcels.filter((p) => !leaving.includes(p)),
				others.readings,
				stored
			);
	return {
		moving,
		emptied,
		changes: left.changes,
		statements: [
			...left.statements,
			...inChunks(moving.map((p) => p.id)).map((ids) =>
				db.update(orderParcels).set({ orderId }).where(inArray(orderParcels.id, ids))
			),
			...deleteParcels(
				db,
				leaving.filter((p) => !moving.includes(p))
			),
			...(emptied ? inChunks(others.kept, 20) : []).map((links) =>
				db
					.insert(orderEmailLinks)
					.values(links.map((link) => ({ ...link, orderId, applied: false })))
					.onConflictDoNothing()
			),
			...unlink(db, emailId, from.id),
			...repointRequests(db, from.id, orderId)
		]
	};
}

/** Parcels this email brought earlier, no longer names, and no other email names. */
export async function staleParcels(
	db: DbInstance,
	order: OrderWithParts,
	emailId: string,
	before: Set<string>,
	stillNamed: Set<string>
): Promise<{ stale: Parcel[]; statements: Statement[] }> {
	const others = await emailsOf(db, order.id, emailId);
	const stale = soleParcels(order, before, others).filter((p) => !stillNamed.has(p.trackingKey));
	return { stale, statements: deleteParcels(db, stale) };
}

/** Adds the reading's parcels to the ones the order keeps, and marks the delivered ones. */
export function planParcels(
	db: DbInstance,
	input: { orderId: string; kept: Parcel[]; reading: Reading; replace: boolean; now: Date }
) {
	const { orderId, kept, reading, replace, now } = input;
	const statements: Statement[] = [];
	const rows = kept.map((p) => ({ ...p, isNew: false }) as Partial<Parcel> & Row);
	type Row = { trackingKey: string; carrier: string; status: string; isNew: boolean };
	let carrierAdded = false;
	let carrierChanged = false;

	for (const parcel of reading.parcels) {
		const trackingKey = compactKey(parcel.trackingNumber);
		if (!trackingKey) continue;
		const carrier = parcel.carrier.trim();
		const known = rows.find((p) => p.trackingKey === trackingKey);
		if (!known) {
			const trackingNumber = parcel.trackingNumber.trim();
			rows.push({ trackingKey, trackingNumber, carrier, status: "unknown", isNew: true });
		} else if (!known.isNew && carrier && carrier !== known.carrier) {
			if (known.carrier && !replace) continue;
			if (known.carrier) carrierChanged = true;
			else carrierAdded = true;
			known.carrier = carrier;
			statements.push(
				db.update(orderParcels).set({ carrier }).where(eq(orderParcels.id, known.id!))
			);
		}
	}

	// A delivered email speaks for the parcels it names, or for the only one there is.
	const named = new Set(parcelKeys(reading));
	const marked = rows.filter(
		(p) =>
			reading.delivered &&
			p.status !== "delivered" &&
			(named.size ? named.has(p.trackingKey) : rows.length === 1)
	);
	for (const p of marked) p.status = "delivered";
	for (const ids of inChunks(marked.filter((p) => !p.isNew).map((p) => p.id!))) {
		statements.push(
			db.update(orderParcels).set({ status: "delivered" }).where(inArray(orderParcels.id, ids))
		);
	}
	for (const chunk of inChunks(
		rows.filter((p) => p.isNew),
		6
	)) {
		statements.push(
			db
				.insert(orderParcels)
				.values(
					chunk.map(({ trackingKey, trackingNumber, carrier, status }) => ({
						orderId,
						trackingKey,
						trackingNumber: trackingNumber!,
						carrier,
						status,
						createdAt: now
					}))
				)
				.onConflictDoNothing()
		);
	}
	return {
		statements,
		rows,
		marked,
		carrierAdded,
		carrierChanged,
		/** True with no parcels at all: then only the email can say. */
		allDelivered: rows.every((p) => p.status === "delivered")
	};
}
