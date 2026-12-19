import { and, eq, inArray, ne, notExists, sql, type AnyColumn } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	orderEmailLinks,
	orderEmails,
	orderItems,
	orderParcels,
	orders
} from "$lib/server/db/schema";
import {
	changedKinds,
	compareItems,
	compareReading,
	MONEY_FIELDS,
	pairItems
} from "$lib/orders/compare";
import { formatCents } from "$lib/orders/format";
import { compactKey, orderKey } from "$lib/orders/text";
import { checkTotal } from "$lib/orders/totals";
import type { OrderStatus, Reading } from "$lib/orders/types";
import { inChunks, runBatch } from "./batch";
import {
	findOrCreateVendor,
	findOrder,
	findOrderByKey,
	loadOrder,
	vendorNameKey,
	type OrderWithParts
} from "./store";

export type Doubt = {
	status: "Needs review" | "Couldn’t read";
	reason: string;
	result: string;
};
export type ApplyMode = "fill" | "replace";
export type Applied = { did: string[]; result: string; orderIds: string[] };

type Email = { id: string; fromAddress: string };
type Statement = PromiseLike<unknown>;

const NOTHING_NEW = "Nothing new";
const KEPT = "Kept the order as it was";
const STATUSES: OrderStatus[] = ["Placed", "Shipped", "Delivered"];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const listed = (parts: string[]) =>
	parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const hasNumber = (number: string | null) => compactKey(number ?? "") !== "";
/** "#S-1016" is kept as "S-1016"; null when there is no number in it. */
const cleanNumber = (number: string) =>
	hasNumber(number) ? number.trim().replace(/^#\s*/, "") : null;
const orderName = (number: string | null, vendor: string) =>
	number ? `Order ${number}` : `${vendor} order`;
const parcelKeys = (reading: Reading) =>
	reading.parcels.map((p) => compactKey(p.trackingNumber)).filter(Boolean);

// ---------------------------------------------------------------------------
// Doubts
// ---------------------------------------------------------------------------

const review = (reason: string, result: string): Doubt => ({
	status: "Needs review",
	reason,
	result
});

function readingDoubt(reading: Reading): Doubt | null {
	const isOrder = reading.type === "order";
	if (isOrder && reading.items.length && reading.totalCents !== null) {
		const { sum, matches } = checkTotal(reading);
		if (!matches) {
			return review(
				"The items, shipping and tax don’t add up to the receipt total. Check the quantities against the PDF.",
				`Total is off by ${formatCents(Math.abs(reading.totalCents - sum))}`
			);
		}
	}
	if (!reading.vendor.trim()) {
		return review("The app couldn’t tell which vendor this is from.", "No vendor found");
	}
	if (isOrder && !hasNumber(reading.orderNumber)) {
		return review(
			"This email has no order number. Check it, then save it as its own order.",
			"No order number found"
		);
	}
	return null;
}

function itemDoubt(reading: Reading): Doubt | null {
	if (reading.type !== "order") return null;
	if (!reading.items.length) {
		return review("The app found no items in this order. Enter them by hand.", "No items found");
	}
	if (reading.items.some((i) => i.qty === null || i.flag.trim())) {
		return review(
			"Some details weren’t clear. Check the marked items.",
			"Some details weren’t clear"
		);
	}
	return null;
}

/** Why an admin should look before these readings are used, or null when they can be applied. */
export async function findDoubt(db: DbInstance, readings: Reading[]): Promise<Doubt | null> {
	const earlier: Reading[] = [];
	for (const reading of readings) {
		if (reading.type === "none") continue;
		const unclear = readingDoubt(reading);
		if (unclear) return unclear;

		const order = await findOrder(db, reading);
		if (reading.type === "shipping" && !order && !hasNumber(reading.orderNumber)) {
			return review(
				"This shipping update doesn’t say which order it is for. Enter the order number.",
				"No matching order"
			);
		}
		const badItems = itemDoubt(reading);
		if (badItems) return badItems;

		const key = orderKey(reading.vendor, reading.orderNumber);
		const twins = earlier.filter(
			(r) => key && r.type === "order" && orderKey(r.vendor, r.orderNumber) === key
		);
		for (const known of [...(order ? [order] : []), ...twins]) {
			const changes = compareReading(known, reading);
			if (!changes.length) continue;
			const number = cleanNumber(known.orderNumber ?? "");
			const name = orderName(number, order?.vendor.name ?? reading.vendor.trim());
			return review(
				`This email disagrees with what we already have for ${number ? `order ${number}` : "this order"}. The order stays as it is until you choose.`,
				`${name}: ${listed(changedKinds(changes))} changed`
			);
		}
		earlier.push(reading);
	}
	return null;
}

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
	mode: ApplyMode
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
		plan.orderId = (await findOrder(db, plan.reading))?.id ?? null;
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

/** Other emails on this order, and the tracking numbers they brought. */
async function otherEmails(db: DbInstance, orderId: string, emailId: string) {
	const rows = await db
		.select({ readings: orderEmails.readings, applied: orderEmailLinks.applied })
		.from(orderEmailLinks)
		.innerJoin(orderEmails, eq(orderEmailLinks.emailId, orderEmails.id))
		.where(and(eq(orderEmailLinks.orderId, orderId), ne(orderEmailLinks.emailId, emailId)));
	return {
		count: rows.length,
		tracking: new Set(rows.filter((r) => r.applied).flatMap((r) => r.readings.flatMap(parcelKeys)))
	};
}

/** Takes this email off an order, and deletes the order when no other email is linked to it. */
const unlink = (db: DbInstance, emailId: string, orderId: string): Statement[] => [
	db
		.delete(orderEmailLinks)
		.where(and(eq(orderEmailLinks.emailId, emailId), eq(orderEmailLinks.orderId, orderId))),
	db
		.delete(orders)
		.where(
			and(
				eq(orders.id, orderId),
				notExists(
					db
						.select({ emailId: orderEmailLinks.emailId })
						.from(orderEmailLinks)
						.where(eq(orderEmailLinks.orderId, orderId))
				)
			)
		)
];

/** Items worth saving: the form can send empty rows. */
const itemRows = (reading: Reading) =>
	reading.items
		.map((i) => ({
			name: i.name.trim() || i.sku.trim(),
			sku: i.sku.trim(),
			qty: i.qty ?? 1,
			unitCents: i.unitCents
		}))
		.filter((i) => i.name);
type ItemRow = ReturnType<typeof itemRows>[number];

const insertItems = (db: DbInstance, orderId: string, rows: ItemRow[], start = 0): Statement[] =>
	inChunks(
		rows.map((row, n) => ({ ...row, orderId, position: start + n })),
		12
	).map((chunk) => db.insert(orderItems).values(chunk));

const sameItems = (a: ItemRow[], b: ItemRow[]) =>
	a.length === b.length &&
	a.every(
		(x, n) =>
			x.name === b[n].name &&
			x.sku === b[n].sku &&
			x.qty === b[n].qty &&
			x.unitCents === b[n].unitCents
	);

/** Keeps a value that arrived since the order was loaded. */
const ifBlank = (column: AnyColumn, value: string | number | null) =>
	sql`coalesce(${column}, ${value})`;

type Outcome = {
	orderId: string;
	number: string | null;
	vendor: string;
	did: string[];
	result: string;
};

type Context = {
	db: DbInstance;
	email: Email;
	mode: ApplyMode;
	readings: Reading[];
	/** Tracking numbers this email had when it was last saved. */
	before: Set<string>;
	/** Orders already written by this call. */
	written: Set<string>;
};

async function writeOrder(ctx: Context, plan: Plan): Promise<Outcome> {
	const { db, email } = ctx;
	const { reading } = plan;
	let order = plan.orderId ? await loadOrder(db, plan.orderId) : null;
	let from = plan.fromId ? await loadOrder(db, plan.fromId) : null;

	const number = cleanNumber(reading.orderNumber);
	const vendorChanged =
		!order ||
		(ctx.mode === "replace" &&
			reading.vendor.trim() !== "" &&
			vendorNameKey(reading.vendor) !== order.vendor.nameKey);
	const vendor = vendorChanged
		? await findOrCreateVendor(db, reading.vendor, senderDomain(email.fromAddress))
		: order!.vendor;
	let nextNumber =
		ctx.mode === "replace"
			? (number ?? order?.orderNumber ?? null)
			: (order?.orderNumber ?? number);
	const wantedKey = orderKey(vendor.name, nextNumber);
	if (wantedKey && wantedKey !== order?.orderKey) {
		const other = await findOrderByKey(db, wantedKey);
		if (other && !order) order = other;
		else if (other && ctx.mode === "replace") [from, order] = [order, other];
		else if (other) nextNumber = order!.orderNumber;
	}
	const nextKey = orderKey(vendor.name, nextNumber);

	// One order entered in two parts: the second part adds to the first instead of replacing it.
	const again = order !== null && ctx.written.has(order.id);
	const replace = ctx.mode === "replace" && !again;
	const isOrder = reading.type === "order";
	const orderId = order?.id ?? crypto.randomUUID();
	const now = new Date();

	const statements: Statement[] = [];
	const set: Record<string, unknown> = {};
	const added: string[] = [];
	const other: { did: string; result: string }[] = [];
	let updated = false;

	// Order number and vendor
	if (order && (nextKey !== order.orderKey || nextNumber !== order.orderNumber)) {
		if (!order.orderNumber) added.push("the order number");
		else if (compactKey(nextNumber ?? "") !== compactKey(order.orderNumber)) {
			other.push({
				did: `Changed the order number to ${nextNumber}`,
				result: "changed the order number"
			});
		} else updated = true;
		Object.assign(set, { orderNumber: nextNumber, orderKey: nextKey });
	}
	if (order && vendor.id !== order.vendorId) {
		updated = true;
		set.vendorId = vendor.id;
	}

	// Items. Shipping emails often list only part of an order, so theirs are never used.
	const items = isOrder ? itemRows(reading) : [];
	const current = order?.items ?? [];
	if (isOrder && !current.length && items.length) {
		statements.push(...insertItems(db, orderId, items));
		if (order) added.push(plural(items.length, "item"));
	} else if (isOrder && replace && !sameItems(current, items)) {
		statements.push(
			db.delete(orderItems).where(eq(orderItems.orderId, orderId)),
			...insertItems(db, orderId, items)
		);
		updated = true;
	} else if (ctx.mode === "replace" && again && compareItems(current, items).length) {
		const start = Math.max(...current.map((i) => i.position)) + 1;
		statements.push(...insertItems(db, orderId, items, start));
		updated = true;
	}

	// Date and money
	const fields = [["orderDate", "Order date"] as const, ...(isOrder ? MONEY_FIELDS : [])];
	for (const [field, label] of fields) {
		const value = reading[field];
		if (!order || value === null || value === order[field]) continue;
		if (order[field] === null) {
			set[field] = replace ? value : ifBlank(orders[field], value);
			added.push(`the ${label.toLowerCase()}`);
		} else if (replace) {
			set[field] = value;
			updated = true;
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
						...(sku ? { sku: items[j].sku } : {})
					})
					.where(eq(orderItems.id, current[i].id))
			);
			prices ||= price;
			skus ||= sku;
		}
		if (prices) added.push("missing prices");
		if (skus) added.push("missing part numbers");
	}

	// Parcels
	let parcels = order?.parcels ?? [];
	const named = new Set(parcelKeys(reading));
	const hadBefore = new Set(parcels.map((p) => p.trackingKey));
	if (replace && order && named.size) {
		// A corrected tracking number takes the place of the one this email brought earlier.
		const others = await otherEmails(db, order.id, email.id);
		const stillNamed = new Set(
			ctx.readings
				.filter((r) => compactKey(r.orderNumber) === compactKey(reading.orderNumber))
				.flatMap(parcelKeys)
		);
		const stale = parcels.filter(
			(p) =>
				ctx.before.has(p.trackingKey) &&
				!stillNamed.has(p.trackingKey) &&
				!others.tracking.has(p.trackingKey)
		);
		if (stale.length) {
			parcels = parcels.filter((p) => !stale.includes(p));
			updated = true;
			for (const chunk of inChunks(stale.map((p) => p.id))) {
				statements.push(db.delete(orderParcels).where(inArray(orderParcels.id, chunk)));
			}
		}
	}

	let level = STATUSES.indexOf(
		reading.delivered
			? "Delivered"
			: reading.type === "shipping" || named.size
				? "Shipped"
				: "Placed"
	);
	if (from && order) {
		// Parcels keep their tracking when they move, and an order marked arrived stays arrived.
		const others = await otherEmails(db, from.id, email.id);
		const emptied = others.count === 0;
		const moving = from.parcels.filter(
			(p) =>
				(emptied || (named.has(p.trackingKey) && !others.tracking.has(p.trackingKey))) &&
				!parcels.some((q) => q.trackingKey === p.trackingKey)
		);
		for (const chunk of inChunks(moving.map((p) => p.id))) {
			statements.push(
				db.update(orderParcels).set({ orderId }).where(inArray(orderParcels.id, chunk))
			);
		}
		parcels = [...parcels, ...moving];
		if (emptied) {
			level = Math.max(level, STATUSES.indexOf(from.status as OrderStatus));
			if (from.arrivedBy && !order.arrivedBy) set.arrivedBy = from.arrivedBy;
		}
		statements.push(...unlink(db, email.id, from.id));
	}

	const fresh = new Map<string, Reading["parcels"][number]>();
	for (const parcel of reading.parcels) {
		const key = compactKey(parcel.trackingNumber);
		const known = parcels.find((p) => p.trackingKey === key);
		if (!key || fresh.has(key)) continue;
		const carrier = parcel.carrier.trim();
		if (!known) fresh.set(key, { carrier, trackingNumber: parcel.trackingNumber.trim() });
		else if (carrier && carrier !== known.carrier && (replace || !known.carrier)) {
			statements.push(
				db.update(orderParcels).set({ carrier }).where(eq(orderParcels.id, known.id))
			);
			if (known.carrier) updated = true;
			else added.push("the carrier");
		}
	}
	for (const chunk of inChunks([...fresh], 6)) {
		statements.push(
			db
				.insert(orderParcels)
				.values(chunk.map(([trackingKey, p]) => ({ ...p, trackingKey, orderId, createdAt: now })))
				.onConflictDoNothing()
		);
	}
	const gained = [
		...parcels,
		...[...fresh].map(([trackingKey, p]) => ({ ...p, trackingKey }))
	].filter((p) => !hadBefore.has(p.trackingKey));
	if (gained.length === 1) {
		added.push(["the", gained[0].carrier, "tracking number"].filter(Boolean).join(" "));
	} else if (gained.length) added.push(plural(gained.length, "tracking number"));

	// Status only moves up
	const status = STATUSES[level];
	if (level > STATUSES.indexOf((order?.status ?? "Placed") as OrderStatus)) {
		if (order) {
			statements.push(
				db
					.update(orders)
					.set({ status })
					.where(and(eq(orders.id, orderId), inArray(orders.status, STATUSES.slice(0, level))))
			);
		}
		if (status === "Delivered" || !gained.length) {
			const word = status.toLowerCase();
			other.push({ did: `Marked the order ${word}`, result: `marked ${word}` });
		}
	}

	// The order itself goes first: if its key was just taken, nothing else has been written.
	if (!order) {
		statements.unshift(
			db.insert(orders).values({
				id: orderId,
				vendorId: vendor.id,
				orderNumber: nextNumber,
				orderKey: nextKey,
				orderDate: reading.orderDate,
				status,
				...(isOrder
					? Object.fromEntries(MONEY_FIELDS.map(([field]) => [field, reading[field]]))
					: {}),
				createdAt: now,
				updatedAt: now
			})
		);
	} else if (statements.length || Object.keys(set).length) {
		statements.unshift(
			db
				.update(orders)
				.set({ ...set, updatedAt: now })
				.where(eq(orders.id, orderId))
		);
	}

	const did = [
		...(order
			? []
			: [`Created the order${items.length ? ` with ${plural(items.length, "item")}` : ""}`]),
		...added.map((what) => `Added ${what}`),
		...(updated ? ["Updated the order"] : []),
		...other.map((o) => o.did)
	];
	if (!did.length) did.push(NOTHING_NEW);

	const [link] = await db
		.select()
		.from(orderEmailLinks)
		.where(and(eq(orderEmailLinks.emailId, email.id), eq(orderEmailLinks.orderId, orderId)))
		.limit(1);
	const history = link?.applied && link.did !== NOTHING_NEW ? link.did : "";
	const linkDid = did
		.filter((d) => !history || (d !== NOTHING_NEW && !history.includes(lowerFirst(d))))
		.reduce((all, d) => (all ? `${all}, ${lowerFirst(d)}` : d), history);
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

	const summary = [
		...(!order && items.length
			? [plural(items.length, "item"), formatCents(reading.totalCents ?? checkTotal(reading).sum)]
			: []),
		...(added.length ? [`added ${listed(added.map((a) => a.replace(/^the /, "")))}`] : []),
		...(updated ? ["updated from this email"] : []),
		...other.map((o) => o.result)
	];
	const name = orderName(nextNumber, vendor.name);
	const title = order ? name : `New ${nextNumber ? lowerFirst(name) : name}`;
	return {
		orderId,
		number: nextNumber,
		vendor: vendor.name,
		did,
		result: summary.length
			? `${title}: ${summary.join(", ")}`
			: order
				? `${name}: nothing new`
				: title
	};
}

/** True when another request saved the same vendor and order number first. */
function isKeyTaken(error: unknown): boolean {
	for (let e = error; e instanceof Error; e = e.cause) {
		if (e.message.includes("UNIQUE constraint failed: orders.order_key")) return true;
	}
	return false;
}

async function writeWithRetry(ctx: Context, plan: Plan): Promise<Outcome> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await writeOrder(ctx, plan);
		} catch (error) {
			// The order exists now, so the next try finds it and merges.
			if (attempt === 3 || !isKeyTaken(error)) throw error;
		}
	}
}

/**
 * Turns an email's readings into orders. "fill" only fills blanks; "replace" is an admin's save, so
 * the given values win. Call it before storing the new readings on the email: the old ones tell
 * which tracking number a corrected one replaces.
 */
export async function applyReadings(
	db: DbInstance,
	email: Email,
	readings: Reading[],
	mode: ApplyMode
): Promise<Applied> {
	const about = readings.filter((r) => r.type !== "none");
	const linked = await loadLinked(db, email.id);
	const [stored] = await db
		.select({ readings: orderEmails.readings })
		.from(orderEmails)
		.where(eq(orderEmails.id, email.id))
		.limit(1);
	const ctx: Context = {
		db,
		email,
		mode,
		readings: about,
		before: new Set(stored?.readings.flatMap(parcelKeys)),
		written: new Set()
	};

	const outcomes = new Map<string, Outcome>();
	for (const plan of await planReadings(db, about, linked, mode)) {
		const outcome = await writeWithRetry(ctx, plan);
		ctx.written.add(outcome.orderId);
		const first = outcomes.get(outcome.orderId);
		if (!first) outcomes.set(outcome.orderId, outcome);
		else if (first.did[0] === NOTHING_NEW) outcomes.set(outcome.orderId, outcome);
		else first.did.push(...outcome.did.filter((d) => d !== NOTHING_NEW && !first.did.includes(d)));
	}

	if (mode === "replace") {
		for (const { order } of linked) {
			if (!outcomes.has(order.id)) await runBatch(db, unlink(db, email.id, order.id));
		}
	}

	const all = [...outcomes.values()];
	return {
		did: all.flatMap((o) => o.did),
		result:
			all.length === 0
				? "Nothing saved"
				: all.length === 1
					? all[0].result
					: `${all.length} orders: ${all.map((o) => o.number ?? o.vendor).join(", ")}`,
		orderIds: all.map((o) => o.orderId)
	};
}

/** Records that an admin looked at a disagreeing email and left the order alone. */
export async function keepOrder(
	db: DbInstance,
	emailId: string,
	readings: Reading[]
): Promise<Applied> {
	const kept = new Map<string, OrderWithParts>();
	for (const reading of readings) {
		const order = reading.type === "none" ? null : await findOrder(db, reading);
		if (order) kept.set(order.id, order);
	}
	const all = [...kept.values()];
	await runBatch(
		db,
		all.map((order) =>
			db
				.insert(orderEmailLinks)
				.values({ emailId, orderId: order.id, did: KEPT, applied: false })
				// An email that was used before keeps saying what it did.
				.onConflictDoNothing()
		)
	);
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
