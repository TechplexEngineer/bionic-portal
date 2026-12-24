import { and, eq, inArray, sql, type AnyColumn } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orderEmailLinks, orderEmails, orderItems, orders } from "$lib/server/db/schema";
import {
	changedKinds,
	compareItems,
	compareReading,
	MONEY_FIELDS,
	pairItems,
	type Change
} from "$lib/orders/compare";
import { formatCents, localDate } from "$lib/orders/format";
import { compactKey, listed, orderKey } from "$lib/orders/text";
import { checkTotal } from "$lib/orders/totals";
import type { OrderStatus, Reading } from "$lib/orders/types";
import { runBatch } from "./batch";
import { disagreement, findDoubt, needsOrder, NO_ORDER, reusedNumber, type Doubt } from "./doubts";
import { filledItems, insertItems, itemRows, itemsOver, keepPartNumbers, sameItems } from "./items";
import { isFarApart, trackedSince } from "./orderDay";
import {
	guard,
	nextVersion,
	emailsOf,
	parcelKeys,
	planLeave,
	planMove,
	planParcels,
	readingsAbout,
	staleParcels,
	unlink
} from "./parcels";
import {
	findOrCreateVendor,
	findOrder,
	findOrderByKey,
	loadOrder,
	UNKNOWN_VENDOR,
	vendorNameKey,
	vendorOf,
	type OrderWithParts
} from "./store";
import {
	cleanNumber,
	didList,
	hasNumber,
	historyLine,
	KEPT,
	NOTHING_NEW,
	orderName,
	plural,
	resultLine,
	type Deeds
} from "./wording";

export { findDoubt, type Doubt };
export type ApplyMode = "fill" | "replace";
/** An order the admin has not seen, and what their save would change on it. */
export type Conflict = {
	orderId: string;
	orderNumber: string | null;
	version: number;
	changes: Change[];
};
/** An order the admin agreed to change, as it was when they were asked. */
export type Confirmed = Pick<Conflict, "orderId" | "version">;
export type Applied = {
	did: string[];
	result: string;
	orderIds: string[];
	/** Set when a reading disagrees with its order as it is now; that reading was not used. */
	doubt?: Doubt;
	/** Set when an admin's save needs these passed back as `confirmed`. */
	conflicts?: Conflict[];
	/** Set with `conflicts` when an order changed since it was compared, so compare it again. */
	moved?: boolean;
};

type Email = { id: string; fromAddress: string };
type Statement = PromiseLike<unknown>;

const STATUSES: OrderStatus[] = ["Placed", "Shipped", "Delivered"];
const DELIVERED = STATUSES.indexOf("Delivered");
const MAX_ATTEMPTS = 5;

// ---------------------------------------------------------------------------
// Which order each reading belongs to
// ---------------------------------------------------------------------------

type Linked = { order: OrderWithParts; applied: boolean };
/** `orderId` null: create one. `fromId`: the order this email was on before its number changed. */
type Plan = { reading: Reading; orderId: string | null; fromId: string | null };

async function loadLinked(db: DbInstance, emailId: string): Promise<Linked[]> {
	const rows = await db
		.select({ orderId: orderEmailLinks.orderId, applied: orderEmailLinks.applied })
		.from(orderEmailLinks)
		.where(eq(orderEmailLinks.emailId, emailId))
		.orderBy(sql`rowid`);
	const linked: Linked[] = [];
	for (const row of rows) {
		const order = await loadOrder(db, row.orderId);
		if (order) linked.push({ order, applied: row.applied });
	}
	return linked;
}

/** How unlike an order a reading is; used to choose between this email's own orders. */
const difference = (order: OrderWithParts, reading: Reading) =>
	compareReading(order, reading).length +
	(vendorNameKey(reading.vendor) === order.vendor.nameKey ? 0 : 1) +
	(hasNumber(reading.orderNumber) === hasNumber(order.orderNumber) ? 0 : 1);

async function planReadings(
	db: DbInstance,
	readings: Reading[],
	linked: Linked[],
	mode: ApplyMode,
	emailDay: string
): Promise<Plan[]> {
	const plans = readings.map((reading): Plan => ({ reading, orderId: null, fromId: null }));
	// Only an order this email's details went into can be renamed or moved by correcting the email.
	const own = linked.filter((l) => l.applied).map((l) => l.order);
	const taken = new Set<string>();
	const takeClosest = (reading: Reading, fits: (order: OrderWithParts) => boolean) => {
		const [best] = own
			.filter((o) => !taken.has(o.id) && fits(o))
			.map((order) => ({ order, n: difference(order, reading) }))
			.sort((a, b) => a.n - b.n);
		if (best) taken.add(best.order.id);
		return best?.order.id ?? null;
	};
	const look = async (plan: Plan) => {
		plan.orderId = (await findOrder(db, plan.reading, emailDay))?.id ?? null;
		if (plan.orderId) taken.add(plan.orderId);
	};

	for (const plan of plans) if (hasNumber(plan.reading.orderNumber)) await look(plan);
	// An order without a number can only be found through this email's own link.
	for (const plan of plans) {
		if (hasNumber(plan.reading.orderNumber)) continue;
		plan.orderId = takeClosest(plan.reading, (o) => !hasNumber(o.orderNumber));
		if (!plan.orderId) await look(plan);
	}
	for (const plan of plans) {
		if (plan.orderId) continue;
		const numbered = hasNumber(plan.reading.orderNumber);
		plan.orderId = takeClosest(
			plan.reading,
			(o) => mode === "replace" || !numbered || !hasNumber(o.orderNumber)
		);
	}
	if (mode === "replace") {
		for (const plan of plans) {
			if (plan.orderId && !linked.some((l) => l.order.id === plan.orderId)) {
				plan.fromId = takeClosest(plan.reading, () => true);
			}
		}
	}
	return plans;
}

/**
 * The order date a reading gives. A shipping update often prints the day it shipped instead, so its
 * date only counts when an admin typed it.
 */
const givenDate = (ctx: Context, reading: Reading): string | null => {
	if (reading.type === "order") return reading.orderDate;
	const isTyped =
		ctx.mode === "replace" &&
		!startedFrom(ctx, reading).some((r) => r.orderDate === reading.orderDate);
	return isTyped ? reading.orderDate : null;
};

/** Keeps a value that arrived since the order was loaded. */
const ifBlank = (column: AnyColumn, value: string | number | null) =>
	sql`coalesce(${column}, ${value})`;

// ---------------------------------------------------------------------------
// The order a reading ends up on
// ---------------------------------------------------------------------------

type Context = {
	db: DbInstance;
	email: Email;
	mode: ApplyMode;
	confirmed: Confirmed[];
	/** The versions of the orders the caller compared; goes up with every write made here. */
	compared: Map<string, number>;
	readings: Reading[];
	linked: Linked[];
	/** The email's readings as last saved: what the admin started from. */
	stored: Reading[];
	/** Orders the stored readings lead to, so the admin was shown them. */
	seen: Set<string>;
	/** Orders already written by this call. */
	written: Set<string>;
	/** Whether the parcels this email brings can still be tracked. */
	isRecent: boolean;
	/** The New York day the email arrived. */
	emailDay: string;
};

/** `order` null: create one. `from`: the order this email leaves. */
type Target = {
	order: OrderWithParts | null;
	from: OrderWithParts | null;
	vendor: string;
	number: string | null;
	/** What would change on an order the admin has not seen; null when they have. */
	unseen: Change[] | null;
};

/** What the email said before about the order this reading is about. */
const startedFrom = ({ stored, readings }: Context, reading: Reading): Reading[] =>
	stored.length === readings.length
		? [stored[readings.indexOf(reading)]]
		: stored.filter((r) => compactKey(r.orderNumber) === compactKey(reading.orderNumber));

/** The vendor an admin typed in place of the one that was read; "" when they left it alone. */
function correctedVendor(ctx: Context, reading: Reading): string {
	const given = vendorOf(reading);
	const index = ctx.readings.indexOf(reading);
	const started = ctx.stored.length === ctx.readings.length ? [ctx.stored[index]] : ctx.stored;
	return started.some((r) => vendorNameKey(r.vendor) === vendorNameKey(given)) ? "" : given;
}

/**
 * The order's number, or null when that is only its purchase order and the reading brings the real one.
 * A reading from another year is about another order with the same purchase order.
 */
const ownNumber = (ctx: Context, order: OrderWithParts, reading: Reading): string | null => {
	const number = compactKey(order.orderNumber ?? "");
	const isPo =
		number === compactKey(reading.poNumber ?? "") &&
		hasNumber(reading.orderNumber) &&
		!isFarApart(order.day, reading.orderDate ?? ctx.emailDay);
	return isPo ? null : order.orderNumber;
};

/** Works out where a reading goes. Writes nothing. */
async function resolveTarget(ctx: Context, { reading, orderId, fromId }: Plan): Promise<Target> {
	const { db } = ctx;
	const replace = ctx.mode === "replace";
	let order = orderId ? await loadOrder(db, orderId) : null;
	let from = fromId ? await loadOrder(db, fromId) : null;
	// An earlier reading of this email may have just created it.
	if (!order && needsOrder(reading) && hasNumber(reading.orderNumber)) {
		order = await findOrder(db, reading, ctx.emailDay);
	}
	const applied = (id: string) =>
		ctx.written.has(id) || ctx.linked.some((l) => l.applied && l.order.id === id);

	const typed = cleanNumber(reading.orderNumber);
	const corrected = order && replace ? correctedVendor(ctx, reading) : "";
	const newVendor = order && corrected !== "" && vendorNameKey(corrected) !== order.vendor.nameKey;
	let vendor = order && !newVendor ? order.vendor.name : vendorOf(reading) || UNKNOWN_VENDOR;
	const own = order ? ownNumber(ctx, order, reading) : null;
	let number = replace ? (typed ?? order?.orderNumber ?? null) : (own ?? typed);
	const key = orderKey(vendor, number);
	const other = key && key !== order?.orderKey ? await findOrderByKey(db, key) : null;
	const newNumber = own && compactKey(number ?? "") !== compactKey(own);

	if (!order) order = other;
	else if (other && !replace) number = order.orderNumber;
	else if (
		other ||
		// Other emails say the order is right as it is, so only this email leaves it.
		((newVendor || newNumber) && (await emailsOf(db, order.id, ctx.email.id)).applied > 0)
	) {
		from = applied(order.id) ? order : from;
		order = other;
	}
	if (order && order === other) vendor = other.vendor.name;
	// A correction can lead back to the order the email is already on.
	if (from?.id === order?.id) from = null;

	const unseen =
		replace && order && !applied(order.id) && !ctx.seen.has(order.id)
			? compareReading(order, {
					...reading,
					items: filledItems(reading)
				})
			: null;
	return { order, from, vendor, number, unseen };
}

const asConflict = ({ order, unseen }: Target, reading: Reading): Conflict => ({
	orderId: order!.id,
	orderNumber: order!.orderNumber,
	version: order!.version,
	changes: unseen ?? compareReading(order!, reading)
});
/** True when the order is not the one the caller compared any more. */
const hasMoved = (ctx: Context, { order }: Target) =>
	order !== null && (ctx.compared.get(order.id) ?? order.version) !== order.version;
const needsConfirming = (ctx: Context, target: Target) =>
	(target.unseen?.length ?? 0) > 0 &&
	!ctx.confirmed.some((c) => c.orderId === target.order?.id && c.version === target.order.version);

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const senderDomain = (address: string) =>
	address.includes("@")
		? (address
				.split("@")
				.pop()!
				.match(/^[\w.-]+/)?.[0] ?? "")
		: "";

type Outcome = {
	orderId: string;
	number: string | null;
	vendor: string;
	did: string[];
	result: string;
};
type Written = { outcome: Outcome } | { doubt: Doubt } | { conflict: Conflict; moved: boolean };

async function writeOrder(ctx: Context, plan: Plan): Promise<Written> {
	const { db, email } = ctx;
	const { reading } = plan;
	const target = await resolveTarget(ctx, plan);
	const { order, from } = target;
	if (!order && ctx.mode === "fill" && needsOrder(reading)) return { doubt: NO_ORDER };
	if (order && ctx.mode === "fill") {
		// Another email may have been applied since the caller looked for doubts.
		const doubt =
			reusedNumber(order, reading, ctx.emailDay) ?? disagreement(order, reading, order.vendor.name);
		if (doubt) return { doubt };
	}
	const moved = hasMoved(ctx, target);
	if (moved || needsConfirming(ctx, target)) {
		return { conflict: asConflict(target, reading), moved };
	}

	// One order entered in two parts: the second part adds to the first instead of replacing it.
	const again = order !== null && ctx.written.has(order.id);
	const sameAsUnseen = target.unseen?.length === 0;
	const replace = ctx.mode === "replace" && !again && !sameAsUnseen;
	const vendor =
		order && vendorNameKey(target.vendor) === order.vendor.nameKey
			? order.vendor
			: await findOrCreateVendor(
					db,
					target.vendor === UNKNOWN_VENDOR ? "" : target.vendor,
					senderDomain(email.fromAddress)
				);
	const own = order ? ownNumber(ctx, order, reading) : null;
	const number = own && !replace ? own : target.number;
	const key = orderKey(vendor.name, number);
	const isOrder = reading.type === "order";
	const orderId = order?.id ?? crypto.randomUUID();
	const now = new Date();

	const statements: Statement[] = [];
	const set: Record<string, unknown> = {};
	const deeds: Deeds = { created: null, added: [], updated: false, other: [] };

	// Order number and vendor
	if (order && (key !== order.orderKey || number !== order.orderNumber)) {
		if (!order.orderNumber) deeds.added.push("the order number");
		else if (compactKey(number ?? "") !== compactKey(order.orderNumber)) {
			deeds.other.push({
				did: `Changed the order number to ${number}`,
				result: "changed the order number"
			});
		} else deeds.updated = true;
		Object.assign(set, { orderNumber: number, orderKey: key });
	}
	if (order && vendor.id !== order.vendorId) {
		deeds.updated = true;
		set.vendorId = vendor.id;
	}

	// Items. Shipping emails often list only part of an order, so theirs are never used.
	const current = order?.items ?? [];
	let items = isOrder ? itemRows(reading) : [];
	// The form never showed this order, so a blank in it says nothing about what is stored.
	if (isOrder && target.unseen) items = itemsOver(current, reading);
	const started = replace && !target.unseen ? startedFrom(ctx, reading) : [];
	if (isOrder && replace && !target.unseen) {
		items = keepPartNumbers(current, items, started.flatMap(itemRows));
	}
	if (isOrder && !current.length && items.length) {
		statements.push(...insertItems(db, orderId, items));
		if (order) deeds.added.push(plural(items.length, "item"));
	} else if (isOrder && replace && !sameItems(current, items)) {
		statements.push(
			db.delete(orderItems).where(eq(orderItems.orderId, orderId)),
			...insertItems(db, orderId, items)
		);
		deeds.updated = true;
	} else if (ctx.mode === "replace" && again && compareItems(current, items).length) {
		const start = Math.max(...current.map((i) => i.position)) + 1;
		statements.push(...insertItems(db, orderId, items, start));
		deeds.updated = true;
	}

	// Date, purchase order and money
	const fields = [
		["orderDate", "order date"] as const,
		["poNumber", "PO number"] as const,
		...(isOrder ? MONEY_FIELDS.map(([field, label]) => [field, label.toLowerCase()] as const) : [])
	];
	// Clearing what this email said clears it on the order, unless another email says it too.
	const cleared = fields.filter(
		([field]) =>
			order &&
			reading[field] == null &&
			order[field] !== null &&
			started.some((r) => r[field] === order[field])
	);
	if (order && cleared.length) {
		const others = (await emailsOf(db, order.id, email.id)).readings.flatMap((r) =>
			readingsAbout(order, r)
		);
		for (const [field] of cleared) {
			if (others.some((r) => r[field] === order[field])) continue;
			set[field] = null;
			deeds.updated = true;
		}
	}
	for (const [field, label] of fields) {
		const value = field === "orderDate" ? givenDate(ctx, reading) : reading[field];
		if (!order || value == null || value === order[field]) continue;
		if (order[field] === null) {
			set[field] = replace ? value : ifBlank(orders[field], value);
			deeds.added.push(`the ${label}`);
		} else if (replace) {
			set[field] = value;
			deeds.updated = true;
		}
	}

	// Blanks inside items the order already has
	if (isOrder && !replace) {
		let [prices, skus] = [false, false];
		for (const [i, j] of pairItems(current, items)) {
			const price = current[i].unitCents === null && items[j].unitCents !== null;
			const sku = !current[i].sku && items[j].sku !== "";
			if (!price && !sku) continue;
			statements.push(
				db
					.update(orderItems)
					.set({
						...(price ? { unitCents: ifBlank(orderItems.unitCents, items[j].unitCents) } : {}),
						...(sku
							? {
									sku: sql`case when ${orderItems.sku} = '' then ${items[j].sku} else ${orderItems.sku} end`
								}
							: {})
					})
					.where(eq(orderItems.id, current[i].id))
			);
			prices ||= price;
			skus ||= sku;
		}
		if (prices) deeds.added.push("missing prices");
		if (skus) deeds.added.push("missing part numbers");
	}

	// Parcels
	const before = new Set(ctx.stored.flatMap(parcelKeys));
	const named = new Set(parcelKeys(reading));
	const had = order?.parcels ?? [];
	let kept = had;
	if (replace && order && named.size) {
		// A corrected tracking number takes the place of the one this email brought earlier.
		const stillNamed = ctx.readings
			.filter((r) => compactKey(r.orderNumber) === compactKey(reading.orderNumber))
			.flatMap(parcelKeys);
		const { stale, statements: removals } = await staleParcels(
			db,
			order,
			email.id,
			before,
			new Set(stillNamed)
		);
		kept = had.filter((p) => !stale.includes(p));
		statements.push(...removals);
		if (stale.length) deeds.updated = true;
	}
	const move = from
		? await planMove(db, {
				emailId: email.id,
				from,
				orderId,
				current: kept,
				named,
				mine: new Set([...before, ...named]),
				stored: ctx.stored
			})
		: null;
	if (move) {
		kept = [...kept, ...move.moving];
		statements.push(...move.statements);
	}
	const parcels = planParcels(db, { orderId, kept, reading, replace, now });
	statements.push(...parcels.statements);
	if (parcels.carrierAdded) deeds.added.push("the carrier");
	if (parcels.carrierChanged) deeds.updated = true;
	const gained = parcels.rows.filter((p) => !had.some((q) => q.trackingKey === p.trackingKey));
	if (gained.length === 1) {
		deeds.added.push(["the", gained[0].carrier, "tracking number"].filter(Boolean).join(" "));
	} else if (gained.length) deeds.added.push(plural(gained.length, "tracking number"));

	// Status only moves up, and to Delivered only when no known parcel is still on its way.
	let level = reading.delivered || reading.type === "shipping" || named.size ? 1 : 0;
	if (parcels.allDelivered && (reading.delivered || parcels.rows.length)) level = DELIVERED;
	if (from && move?.emptied) {
		const arrivedBy = order?.arrivedBy ?? from.arrivedBy;
		const was = STATUSES.indexOf(from.status as OrderStatus);
		level = Math.max(
			level,
			was === DELIVERED && !parcels.allDelivered && !arrivedBy ? DELIVERED - 1 : was
		);
		if (from.arrivedBy && !order?.arrivedBy) set.arrivedBy = from.arrivedBy;
	}
	// A parcel nobody knew of can't have arrived yet, whatever the others did. One from an old email
	// is not tracked, so nothing would ever close the order again.
	const reopened =
		ctx.isRecent &&
		order?.status === "Delivered" &&
		!order.arrivedBy &&
		!set.arrivedBy &&
		gained.some((p) => p.status !== "delivered");
	if (reopened) set.status = "Shipped";
	const status = STATUSES[level];
	const raised = !reopened && level > STATUSES.indexOf((order?.status ?? "Placed") as OrderStatus);
	if (raised && order) {
		statements.push(
			db
				.update(orders)
				.set({ status })
				.where(and(eq(orders.id, orderId), inArray(orders.status, STATUSES.slice(0, level))))
		);
	}
	if (raised && (level === DELIVERED || (!gained.length && !parcels.marked.length))) {
		const word = status.toLowerCase();
		deeds.other.push({ did: `Marked the order ${word}`, result: `marked ${word}` });
	} else if (parcels.marked.length) {
		const what =
			parcels.marked.length === 1
				? [parcels.marked[0].carrier, "parcel"].filter(Boolean).join(" ")
				: plural(parcels.marked.length, "parcel");
		deeds.other.push({
			did: `Marked ${parcels.marked.length === 1 ? "the " : ""}${what} delivered`,
			result: `marked ${what} delivered`
		});
	}
	if (from && order) {
		const old = from.orderNumber ? ` from order ${from.orderNumber}` : "";
		deeds.other.push({
			did: `Moved this email${old || " here"}`,
			result: `moved${old || " here"}`
		});
	}
	if (!order) {
		deeds.created = {
			items: items.length,
			total: formatCents(reading.totalCents ?? checkTotal(reading).sum)
		};
	}

	const did = didList(deeds);
	const [link] = await db
		.select()
		.from(orderEmailLinks)
		.where(and(eq(orderEmailLinks.emailId, email.id), eq(orderEmailLinks.orderId, orderId)))
		.limit(1);
	const linkDid = historyLine(link?.applied ? link.did : null, did);
	const outcome: Outcome = {
		orderId,
		number,
		vendor: vendor.name,
		did,
		result: resultLine(deeds, number, vendor.name)
	};

	const changed = statements.length > 0 || Object.keys(set).length > 0;
	if (order && !changed && link?.applied && link.did === linkDid) return { outcome };

	// These go first: when another request was faster they fail, and nothing else is written.
	statements.unshift(
		...(from ? [guard(db, from, move?.changes)] : []),
		order
			? db
					.update(orders)
					.set({
						...set,
						version: nextVersion(order.version),
						...(changed ? { updatedAt: now } : {})
					})
					.where(eq(orders.id, orderId))
			: db.insert(orders).values({
					id: orderId,
					vendorId: vendor.id,
					orderNumber: number,
					orderKey: key,
					orderDate: givenDate(ctx, reading),
					poNumber: reading.poNumber ?? null,
					status,
					...(isOrder
						? Object.fromEntries(MONEY_FIELDS.map(([field]) => [field, reading[field]]))
						: {}),
					...set,
					createdAt: now,
					updatedAt: now
				})
	);
	statements.push(
		db
			.insert(orderEmailLinks)
			.values({ emailId: email.id, orderId, did: linkDid, applied: true })
			.onConflictDoUpdate({
				target: [orderEmailLinks.emailId, orderEmailLinks.orderId],
				set: { did: linkDid, applied: true }
			})
	);
	await runBatch(db, statements);
	for (const o of [order, from]) {
		if (o && ctx.compared.has(o.id)) ctx.compared.set(o.id, o.version + 1);
	}
	return { outcome };
}

/** True when another request created, changed or deleted the order since it was loaded. */
function isOvertaken(error: unknown): boolean {
	for (let e = error; e instanceof Error; e = e.cause) {
		if (
			e.message.includes("UNIQUE constraint failed: orders.order_key") ||
			e.message.includes("NOT NULL constraint failed: orders.version") ||
			e.message.includes("FOREIGN KEY constraint failed")
		) {
			return true;
		}
	}
	return false;
}

/** Runs `attempt` again, from loading on, while other requests get in between. */
async function retrying<T>(attempt: (n: number) => Promise<T>): Promise<T> {
	for (let n = 1; ; n++) {
		try {
			return await attempt(n);
		} catch (error) {
			if (n === MAX_ATTEMPTS || !isOvertaken(error)) throw error;
		}
	}
}

const writeReading = (ctx: Context, plans: Plan[], index: number): Promise<Written> =>
	retrying(async (attempt) => {
		if (attempt === 1) return writeOrder(ctx, plans[index]);
		ctx.linked = await loadLinked(ctx.db, ctx.email.id);
		const again = await planReadings(ctx.db, ctx.readings, ctx.linked, ctx.mode, ctx.emailDay);
		return writeOrder(ctx, again[index]);
	});

/** Takes the email off orders its readings no longer lead to. */
async function leaveOthers(ctx: Context, stay: Set<string>): Promise<void> {
	const { db, email } = ctx;
	for (const { order, applied } of await loadLinked(db, email.id)) {
		if (stay.has(order.id)) continue;
		await retrying(async () => {
			const fresh = await loadOrder(db, order.id);
			if (!fresh) return;
			if (!applied) return runBatch(db, [guard(db, fresh), ...unlink(db, email.id, order.id)]);
			await runBatch(db, await planLeave(db, fresh, email.id, ctx.stored));
		});
	}
}

const conflictResult = (conflicts: Conflict[]) =>
	conflicts
		.map(
			(c) =>
				`${c.orderNumber ? `Order ${c.orderNumber}` : "The order"}: ${listed(changedKinds(c.changes))} would change`
		)
		.join(", ");

/**
 * Turns an email's readings into orders. "fill" only fills blanks; "replace" is an admin's save, so
 * the given values win. Call it before storing the new readings on the email: the old ones tell
 * what the admin corrected and which orders they were shown.
 *
 * Nothing is written when an admin's save would change an order they were not shown: `conflicts`
 * says what, and the same call with those as `confirmed` goes ahead, unless an order changed since.
 * `compared` has the orders the caller compared itself: when one changed since, the save stops too.
 */
export async function applyReadings(
	db: DbInstance,
	email: Email,
	readings: Reading[],
	mode: ApplyMode,
	options: { confirmed?: Confirmed[]; compared?: Confirmed[] } = {}
): Promise<Applied> {
	const [row] = await db
		.select({ readings: orderEmails.readings, receivedAt: orderEmails.receivedAt })
		.from(orderEmails)
		.where(eq(orderEmails.id, email.id))
		.limit(1);
	const stored = (row?.readings ?? []).filter((r) => r.type !== "none");
	const emailDay = localDate(row?.receivedAt ?? new Date());
	const seen = new Set<string>();
	if (mode === "replace") {
		for (const reading of stored) {
			const order = await findOrder(db, reading, emailDay);
			if (order) seen.add(order.id);
		}
	}
	const ctx: Context = {
		db,
		email,
		mode,
		confirmed: options.confirmed ?? [],
		compared: new Map((options.compared ?? []).map((c) => [c.orderId, c.version])),
		readings: readings.filter((r) => r.type !== "none"),
		linked: await loadLinked(db, email.id),
		stored,
		seen,
		written: new Set(),
		isRecent: !!row && localDate(row.receivedAt) >= trackedSince(localDate(new Date())),
		emailDay
	};
	const plans = await planReadings(db, ctx.readings, ctx.linked, mode, emailDay);

	const conflicts: Conflict[] = [];
	let asking = false;
	let moved = false;
	if (mode === "replace") {
		for (const plan of plans) {
			const target = await resolveTarget(ctx, plan);
			const isMoved = hasMoved(ctx, target);
			if (isMoved || target.unseen?.length) conflicts.push(asConflict(target, plan.reading));
			moved ||= isMoved;
			asking ||= isMoved || needsConfirming(ctx, target);
		}
		// All of them, so passing them back confirms the whole save.
		if (asking) {
			return { did: [], result: conflictResult(conflicts), orderIds: [], conflicts, moved };
		}
		conflicts.length = 0;
	}

	const outcomes = new Map<string, Outcome>();
	let doubt: Doubt | undefined;
	for (let i = 0; i < plans.length; i++) {
		const written = await writeReading(ctx, plans, i);
		if ("doubt" in written) doubt ??= written.doubt;
		else if ("conflict" in written) {
			conflicts.push(written.conflict);
			moved ||= written.moved;
		} else {
			const { outcome } = written;
			ctx.written.add(outcome.orderId);
			const first = outcomes.get(outcome.orderId);
			if (!first || first.did[0] === NOTHING_NEW) outcomes.set(outcome.orderId, outcome);
			else {
				first.did.push(...outcome.did.filter((d) => d !== NOTHING_NEW && !first.did.includes(d)));
			}
		}
	}
	// With a reading left unsaved, the email's old orders may still be the right ones.
	if (mode === "replace" && !conflicts.length) await leaveOthers(ctx, ctx.written);

	const all = [...outcomes.values()];
	let result = "Nothing saved";
	if (doubt) result = doubt.result;
	else if (conflicts.length) result = conflictResult(conflicts);
	else if (all.length === 1) result = all[0].result;
	else if (all.length) {
		result = `${all.length} orders: ${all.map((o) => o.number ?? o.vendor).join(", ")}`;
	}
	return {
		did: all.flatMap((o) => o.did),
		result,
		orderIds: all.map((o) => o.orderId),
		...(doubt ? { doubt } : {}),
		...(conflicts.length ? { conflicts, moved } : {})
	};
}

/** Records that an admin looked at a disagreeing email and left these orders alone. */
export async function keepOrders(
	db: DbInstance,
	emailId: string,
	all: OrderWithParts[]
): Promise<Applied> {
	for (const { id } of all) {
		const [link] = await db
			.select({ did: orderEmailLinks.did })
			.from(orderEmailLinks)
			.where(and(eq(orderEmailLinks.emailId, emailId), eq(orderEmailLinks.orderId, id)));
		const did = historyLine(link?.did ?? null, [KEPT]);
		await runBatch(db, [
			// Nothing here depends on the order's details, but others must notice the new link.
			db
				.update(orders)
				.set({ version: sql`${orders.version} + 1` })
				.where(eq(orders.id, id)),
			db
				.insert(orderEmailLinks)
				.values({ emailId, orderId: id, did, applied: false })
				// An email that was used before still counts as used.
				.onConflictDoUpdate({
					target: [orderEmailLinks.emailId, orderEmailLinks.orderId],
					set: { did }
				})
		]);
	}
	return {
		did: all.map(() => KEPT),
		result:
			all.length === 1
				? `${orderName(all[0].orderNumber, all[0].vendor.name)}: kept as it was`
				: all.length
					? `${all.length} orders: kept as they were`
					: "Nothing saved",
		orderIds: all.map((o) => o.id)
	};
}
