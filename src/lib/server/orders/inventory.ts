import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	inventoryCounts,
	inventoryItems,
	inventoryLog,
	inventoryParts,
	orderItems,
	orderParcels,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import { daysBetween, localDate } from "$lib/orders/format";
import type { CountProgress, ItemPart, ItemView } from "$lib/orders/inventory";
import { orderGroup, shownStatus } from "$lib/orders/status";
import { compactKey, itemKey } from "$lib/orders/text";
import type { OrderStatus } from "$lib/orders/types";
import { runBatch } from "./batch";
import { firstEmailAt, newestFirst, orderDay } from "./orderDay";

type Statement = PromiseLike<unknown>;
type Row = typeof inventoryItems.$inferSelect;
type Link = typeof inventoryParts.$inferSelect;
type Line = {
	orderId: string;
	orderNumber: string | null;
	vendorId: string;
	vendor: string;
	key: string;
	name: string;
	sku: string;
	qty: number;
	unitCents: number | null;
	day: string | null;
	where: "received" | "coming" | "unconfirmed";
};

/** An item with everything its numbers come from. `row` is null until a person touches it. */
type Stock = { row: Row | null; lines: Line[]; links: Link[]; view: ItemView };
type Count = typeof inventoryCounts.$inferSelect;

/**
 * Orders placed longer than this before a count add nothing after it: they were on the shelf, or
 * gone, already. Otherwise old emails read later would add their items again.
 */
const LATE_DAYS = 60;

const total = (lines: Line[], where: Line["where"]) =>
	lines.reduce((sum, l) => sum + (l.where === where ? l.qty : 0), 0);

const receivedFor = (lines: Line[], baseDay: string | null) =>
	total(
		lines.filter((l) => !baseDay || !l.day || daysBetween(l.day, baseDay) <= LATE_DAYS),
		"received"
	);

/** Received after the base. Never negative: an order corrected later doesn't undo a count. */
const receivedSince = (row: Row | null, lines: Line[]) =>
	Math.max(0, receivedFor(lines, row?.baseDay ?? null) - (row?.baseReceived ?? 0));

const onHand = (row: Row | null, lines: Line[]) =>
	Math.max(0, (row?.baseQty ?? 0) + receivedSince(row, lines));

/** Starts the arithmetic afresh from `qty` on `day`. */
const basedOn = (qty: number, lines: Line[], day: string) => ({
	baseQty: qty,
	baseDay: day,
	baseReceived: receivedFor(lines, day)
});

const linkKey = (vendorId: string, key: string) => `${vendorId}~${key}`;

/** A line without a part number may get one from a later email, so its name is looked up as well. */
const linkOf = (line: Line, links: Map<string, Link>) =>
	links.get(linkKey(line.vendorId, line.key)) ??
	links.get(linkKey(line.vendorId, compactKey(line.name)));

async function loadLines(db: DbInstance, today: string): Promise<Line[]> {
	const found = await db
		.select({
			order: orders,
			firstEmail: firstEmailAt,
			vendor: orderVendors.name,
			name: orderItems.name,
			sku: orderItems.sku,
			qty: orderItems.qty,
			unitCents: orderItems.unitCents
		})
		.from(orderItems)
		.innerJoin(orders, eq(orderItems.orderId, orders.id))
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.orderBy(desc(orders.createdAt), asc(orders.id), asc(orderItems.position));
	const parcels = await db
		.select({
			orderId: orderParcels.orderId,
			carrierUpdatedAt: orderParcels.carrierUpdatedAt
		})
		.from(orderParcels);
	const parcelsOf = Map.groupBy(parcels, (p) => p.orderId);
	return found
		.map(({ order, firstEmail, vendor, name, sku, qty, unitCents }): Line => {
			const day = orderDay(order.orderDate, firstEmail);
			const shown = shownStatus(
				{
					status: order.status as OrderStatus,
					orderDate: day,
					updatedAt: order.updatedAt,
					parcels: parcelsOf.get(order.id) ?? []
				},
				today
			);
			const group = orderGroup(shown, day, today);
			return {
				orderId: order.id,
				orderNumber: order.orderNumber,
				vendorId: order.vendorId,
				vendor,
				key: itemKey({ sku, name }),
				name,
				sku,
				qty,
				unitCents,
				day,
				where:
					group === "Delivered" ? "received" : group === "Not here yet" ? "coming" : "unconfirmed"
			};
		})
		.sort((a, b) => newestFirst(a.day, b.day));
}

const partsOf = (lines: Line[], links: Link[], vendors: Map<string, string>): ItemPart[] => {
	const parts = new Map<string, ItemPart>();
	for (const { vendorId, key, vendor, name, sku } of lines) {
		const id = linkKey(vendorId, key);
		if (!parts.has(id)) parts.set(id, { vendorId, key, vendor, name, sku });
	}
	for (const { vendorId, partKey: key, name, sku } of links) {
		const id = linkKey(vendorId, key);
		// The same part, ordered since then with a part number.
		const renamed = lines.some((l) => l.vendorId === vendorId && compactKey(l.name) === key);
		if (parts.has(id) || renamed) continue;
		parts.set(id, { vendorId, key, vendor: vendors.get(vendorId) ?? "", name, sku });
	}
	return [...parts.values()];
};

const openCount = async (db: DbInstance): Promise<Count | null> => {
	const [count] = await db
		.select()
		.from(inventoryCounts)
		.where(isNull(inventoryCounts.finishedAt))
		.orderBy(desc(inventoryCounts.startedAt))
		.limit(1);
	return count ?? null;
};

async function loadStock(db: DbInstance, today: string) {
	const [lines, rows, linkRows, vendorRows, count] = await Promise.all([
		loadLines(db, today),
		db.select().from(inventoryItems),
		db.select().from(inventoryParts),
		db.select({ id: orderVendors.id, name: orderVendors.name }).from(orderVendors),
		openCount(db)
	]);
	const links = new Map(linkRows.map((l) => [linkKey(l.vendorId, l.partKey), l]));
	const vendors = new Map(vendorRows.map((v) => [v.id, v.name]));
	const linesOf = Map.groupBy(lines, (l) => linkOf(l, links)?.itemId ?? linkKey(l.vendorId, l.key));
	const linksOf = Map.groupBy(linkRows, (l) => l.itemId);

	const make = (id: string, row: Row | null): Stock => {
		const lines = linesOf.get(id) ?? [];
		const links = linksOf.get(id) ?? [];
		const have = onHand(row, lines);
		const countedAt = row?.countedAt ?? null;
		return {
			row,
			lines,
			links,
			view: {
				id,
				name: row?.name ?? lines[0].name,
				partNumber: row?.partNumber ?? "",
				location: row?.location ?? "",
				notes: row?.notes ?? "",
				byHand: row?.byHand ?? false,
				onHand: have,
				coming: total(lines, "coming"),
				unconfirmed: total(lines, "unconfirmed"),
				countedDay: countedAt && localDate(countedAt),
				countedBy: row?.countedBy ?? null,
				lastOrdered: lines[0]?.day ?? null,
				removed: !!row?.removedAt,
				toCount:
					!!count && !row?.removedAt && have > 0 && !(countedAt && countedAt >= count.startedAt),
				parts: partsOf(lines, links, vendors)
			}
		};
	};
	const stored = new Set(rows.map((r) => r.id));
	const stock = [
		...rows.map((row) => make(row.id, row)),
		...[...linesOf.keys()].filter((id) => !stored.has(id)).map((id) => make(id, null))
	].sort((a, b) => a.view.name.localeCompare(b.view.name, "en", { numeric: true }));
	return { stock, links, vendors, count };
}

/** Also finds an ordered part by its first address after it got a row or was merged. */
const find = (stock: Stock[], id: string) =>
	stock.find((s) => s.view.id === id) ??
	stock.find((s) => s.view.parts.some((p) => linkKey(p.vendorId, p.key) === id));

export async function loadItems(
	db: DbInstance,
	today: string
): Promise<{ items: ItemView[]; count: CountProgress | null }> {
	const { stock, count } = await loadStock(db, today);
	const items = stock.map((s) => s.view);
	if (!count) return { items, count: null };
	const done = stock.filter(
		(s) => s.row?.countedAt && !s.row.removedAt && s.row.countedAt >= count.startedAt
	).length;
	return {
		items,
		count: {
			day: localDate(count.startedAt),
			by: count.startedBy,
			done,
			total: done + items.filter((i) => i.toCount).length
		}
	};
}

export type ItemPurchase = Pick<
	Line,
	"orderId" | "orderNumber" | "vendor" | "day" | "qty" | "unitCents" | "where"
>;
export type ItemDetail = {
	item: ItemView;
	purchases: ItemPurchase[];
	log: { id: string; day: string; did: string; note: string; by: string }[];
	/** Every other item, to merge with. */
	others: ItemView[];
};

export async function loadItem(
	db: DbInstance,
	id: string,
	today: string
): Promise<ItemDetail | null> {
	const { stock } = await loadStock(db, today);
	const found = find(stock, id);
	if (!found) return null;
	const log = found.row
		? await db
				.select()
				.from(inventoryLog)
				.where(eq(inventoryLog.itemId, found.row.id))
				.orderBy(desc(inventoryLog.createdAt), desc(sql`rowid`))
		: [];
	return {
		item: found.view,
		purchases: found.lines.map(({ orderId, orderNumber, vendor, day, qty, unitCents, where }) => ({
			orderId,
			orderNumber,
			vendor,
			day,
			qty,
			unitCents,
			where
		})),
		log: log.map(({ id, createdAt, did, note, by }) => ({
			id,
			day: localDate(createdAt),
			did,
			note,
			by
		})),
		others: stock.filter((s) => s !== found && !s.view.removed).map((s) => s.view)
	};
}

export type Result = { ok: true; id: string; notice: string } | Failure;
export type Failure = { ok: false; status: number; message: string };

const refuse = (status: number, message: string): Failure => ({ ok: false, status, message });
const GONE = refuse(404, "This item no longer exists. Go back to the list to see what does.");
const CHANGED = refuse(409, "This item just changed. Reload to see it, then try again.");

const MAX_QTY = 1_000_000;
/** A whole number from `min`, or null. */
export const parseQty = (text: string, min: number): number | null => {
	const t = text.trim();
	if (!/^\d+$/.test(t)) return null;
	const n = Number(t);
	return n >= min && n <= MAX_QTY ? n : null;
};

const LIMITS = { name: 200, partNumber: 100, location: 100, notes: 2000 };
export type Details = { name: string; partNumber: string; location: string; notes: string };
const cleaned = (d: Details): Details | Failure => {
	const out = {
		name: d.name.trim(),
		partNumber: d.partNumber.trim(),
		location: d.location.trim(),
		notes: d.notes.trim()
	};
	if (!out.name) return refuse(400, "Enter a name.");
	if (out.name.length > LIMITS.name)
		return refuse(400, `Keep the name under ${LIMITS.name} characters.`);
	if (out.partNumber.length > LIMITS.partNumber || out.location.length > LIMITS.location) {
		return refuse(400, "Keep the part number and location under 100 characters.");
	}
	if (out.notes.length > LIMITS.notes) {
		return refuse(400, `Keep the notes under ${LIMITS.notes} characters.`);
	}
	return out;
};

const logged = (db: DbInstance, itemId: string, did: string, by: string, at: Date, note = "") =>
	db.insert(inventoryLog).values({ itemId, did, note, by, createdAt: at });

/** Changes an item, or makes the whole batch fail when it changed since it was loaded. */
const change = (db: DbInstance, row: Row, set: Partial<typeof inventoryItems.$inferInsert>) =>
	db
		.update(inventoryItems)
		.set({
			...set,
			version: sql`case when ${inventoryItems.version} = ${row.version} then ${row.version + 1} else null end`
		})
		.where(eq(inventoryItems.id, row.id));

/** Runs a batch of `change`s; false when another person was first. */
async function saved(db: DbInstance, rows: Row[], statements: Statement[]): Promise<boolean> {
	try {
		await runBatch(db, statements);
		return true;
	} catch (e) {
		for (const row of rows) {
			const [now] = await db
				.select({ version: inventoryItems.version })
				.from(inventoryItems)
				.where(eq(inventoryItems.id, row.id));
			if (now?.version !== row.version) return false;
		}
		throw e;
	}
}

/** The item's row, made now for an ordered part that nobody touched before. */
async function rowOf(db: DbInstance, { row, view }: Stock, now: Date): Promise<Row | null> {
	if (row) return row;
	const values = { id: crypto.randomUUID(), name: view.name, createdAt: now };
	const [{ vendorId, key, name, sku }] = view.parts;
	try {
		await runBatch(db, [
			db.insert(inventoryItems).values(values),
			db.insert(inventoryParts).values({ vendorId, partKey: key, itemId: values.id, name, sku })
		]);
	} catch (e) {
		// Someone else touched the same part a moment ago.
		const [taken] = await db
			.select()
			.from(inventoryParts)
			.where(and(eq(inventoryParts.vendorId, vendorId), eq(inventoryParts.partKey, key)));
		if (taken) return null;
		throw e;
	}
	const [made] = await db.select().from(inventoryItems).where(eq(inventoryItems.id, values.id));
	return made;
}

type Who = { by: string; now?: Date };

/** Loads one item, gives it a row, and applies one change to it. */
async function edit(
	db: DbInstance,
	id: string,
	{ by, now = new Date() }: Who,
	make: (
		stock: Stock,
		today: string
	) =>
		| Failure
		| {
				set: Partial<typeof inventoryItems.$inferInsert>;
				did: string;
				note?: string;
				notice: string;
		  }
): Promise<Result> {
	const today = localDate(now);
	const { stock } = await loadStock(db, today);
	const found = find(stock, id);
	if (!found) return GONE;
	const made = make(found, today);
	if ("ok" in made) return made;
	const row = await rowOf(db, found, now);
	if (!row) return CHANGED;
	const done = await saved(
		db,
		[row],
		[change(db, row, made.set), logged(db, row.id, made.did, by, now, made.note)]
	);
	return done ? { ok: true, id: row.id, notice: made.notice } : CHANGED;
}

export async function addItem(
	db: DbInstance,
	input: Details & { qty: string },
	{ by, now = new Date() }: Who
): Promise<Result> {
	const details = cleaned(input);
	if ("ok" in details) return details;
	const qty = parseQty(input.qty, 0);
	if (qty === null) return refuse(400, "Enter how many there are, as a whole number.");
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(inventoryItems).values({
			id,
			...details,
			byHand: true,
			...basedOn(qty, [], localDate(now)),
			countedAt: now,
			countedBy: by,
			createdAt: now
		}),
		logged(db, id, `Added to the inventory with ${qty}`, by, now)
	]);
	return { ok: true, id, notice: `Added “${details.name}”.` };
}

export const countItem = (
	db: DbInstance,
	id: string,
	input: { qty: string; note: string },
	who: Who
): Promise<Result> =>
	edit(db, id, who, ({ lines, view }, today) => {
		const qty = parseQty(input.qty, 0);
		if (qty === null) return refuse(400, "Enter the number you counted, 0 or more.");
		return {
			set: { ...basedOn(qty, lines, today), countedAt: who.now ?? new Date(), countedBy: who.by },
			did: qty === view.onHand ? `Counted ${qty}` : `Counted ${qty}, was ${view.onHand}`,
			note: input.note.trim().slice(0, 200),
			notice: `Counted ${qty} of “${view.name}”.`
		};
	});

export const adjustItem = (
	db: DbInstance,
	id: string,
	input: { qty: string; note: string; how: "use" | "add" },
	who: Who
): Promise<Result> =>
	edit(db, id, who, ({ row, lines, view }) => {
		const qty = parseQty(input.qty, 1);
		if (qty === null) return refuse(400, "Enter how many, 1 or more.");
		const using = input.how === "use";
		if (using && qty > view.onHand) {
			return refuse(400, `Only ${view.onHand} on hand. If that is wrong, save a new count.`);
		}
		const next = view.onHand + (using ? -qty : qty);
		return {
			set: { baseQty: next - receivedSince(row, lines) },
			did: using ? `Used ${qty}, ${next} left` : `Added ${qty}, ${next} now`,
			note: input.note.trim().slice(0, 200),
			notice: `${using ? "Took" : "Added"} ${qty}. ${next} of “${view.name}” on hand.`
		};
	});

export const editItem = (db: DbInstance, id: string, input: Details, who: Who): Promise<Result> =>
	edit(db, id, who, () => {
		const details = cleaned(input);
		if ("ok" in details) return details;
		return { set: details, did: "Changed the details", notice: `Saved “${details.name}”.` };
	});

export const removeItem = (
	db: DbInstance,
	id: string,
	removed: boolean,
	who: Who
): Promise<Result> =>
	edit(db, id, who, ({ view }) => ({
		set: { removedAt: removed ? (who.now ?? new Date()) : null },
		did: removed ? "Removed from the inventory" : "Put back in the inventory",
		notice: removed ? `Removed “${view.name}”.` : `Put back “${view.name}”.`
	}));

/** What merging `from` into `into` would lose, kept in the notes where the search still finds it. */
const mergedDetails = (into: ItemView, from: ItemView) => {
	const other = [
		from.name === into.name ? "" : from.name,
		from.partNumber === into.partNumber ? "" : from.partNumber
	]
		.filter(Boolean)
		.join(", ");
	const elsewhere =
		into.location && from.location && into.location !== from.location
			? `Also kept in ${from.location}`
			: "";
	return {
		location: into.location || from.location,
		notes: [into.notes, other && `Also called ${other}`, elsewhere, from.notes]
			.filter(Boolean)
			.join("\n")
	};
};

/** Makes two items one. Later orders of either one's parts go to the item that stays. */
export async function mergeItems(
	db: DbInstance,
	intoId: string,
	fromId: string,
	{ by, now = new Date() }: Who
): Promise<Result> {
	const today = localDate(now);
	const { stock } = await loadStock(db, today);
	const [into, from] = [find(stock, intoId), find(stock, fromId)];
	if (!into || !from) return GONE;
	if (into === from) return refuse(400, "Choose another item to merge.");
	if (into.view.removed || from.view.removed) {
		return refuse(409, "One of these items was removed. Put it back first.");
	}
	const [keep, gone] = [await rowOf(db, into, now), await rowOf(db, from, now)];
	if (!keep || !gone) return CHANGED;

	const lines = [...into.lines, ...from.lines];
	const qty = into.view.onHand + from.view.onHand;
	const base =
		keep.baseDay || gone.baseDay
			? basedOn(qty, lines, today)
			: { baseQty: qty - receivedFor(lines, null), baseDay: null, baseReceived: 0 };
	// Counted only if all of it was; the older count is the one that holds for both.
	const nothing = (s: Stock) => !s.row?.countedAt && s.view.onHand === 0;
	const counts = [into, from].filter((s) => !nothing(s)).map((s) => s.row);
	const counted = counts.every((r) => r?.countedAt)
		? counts.sort((a, b) => a!.countedAt!.getTime() - b!.countedAt!.getTime())[0]
		: null;

	const done = await saved(
		db,
		[keep, gone],
		[
			change(db, keep, {
				...base,
				...mergedDetails(into.view, from.view),
				byHand: keep.byHand || gone.byHand,
				countedAt: counted?.countedAt ?? null,
				countedBy: counted?.countedBy ?? null
			}),
			change(db, gone, {}),
			db.update(inventoryParts).set({ itemId: keep.id }).where(eq(inventoryParts.itemId, gone.id)),
			db.update(inventoryLog).set({ itemId: keep.id }).where(eq(inventoryLog.itemId, gone.id)),
			db.delete(inventoryItems).where(eq(inventoryItems.id, gone.id)),
			logged(db, keep.id, `Merged in “${from.view.name}”, ${qty} together`, by, now)
		]
	);
	return done
		? {
				ok: true,
				id: keep.id,
				notice: `Merged “${from.view.name}” into “${into.view.name}”. ${qty} on hand.`
			}
		: CHANGED;
}

/** Whether a part can become an item of its own again: something has to stay behind. */
export const canSeparate = (item: ItemView): boolean => item.byHand || item.parts.length > 1;

/** Takes one vendor's part out of an item again, with its share of the stock. */
export async function separatePart(
	db: DbInstance,
	id: string,
	part: { vendorId: string; key: string },
	{ by, now = new Date() }: Who
): Promise<Result> {
	const today = localDate(now);
	const { stock, links } = await loadStock(db, today);
	const from = find(stock, id);
	const found = from?.view.parts.find((p) => p.vendorId === part.vendorId && p.key === part.key);
	if (!from?.row || !found) return GONE;
	if (!canSeparate(from.view)) return refuse(400, "This is the only part of this item.");

	const item = { id: crypto.randomUUID(), name: found.name, createdAt: now };
	const link: Link = {
		vendorId: found.vendorId,
		partKey: found.key,
		itemId: item.id,
		name: found.name,
		sku: found.sku
	};
	const after = new Map(links).set(linkKey(link.vendorId, link.partKey), link);
	const isMoved = (l: Line) => linkOf(l, after)?.itemId === item.id;
	const [moved, left] = [from.lines.filter(isMoved), from.lines.filter((l) => !isMoved(l))];
	// Nobody knows which of the counted ones were bought where: up to all that were received.
	const share = Math.min(total(moved, "received"), from.view.onHand);
	const rest = from.view.onHand - share;
	const base = (qty: number, lines: Line[]) =>
		from.row!.baseDay
			? basedOn(qty, lines, today)
			: { baseQty: qty - receivedFor(lines, null), baseDay: null, baseReceived: 0 };
	const label = [found.vendor, found.sku].filter(Boolean).join(" ") || found.name;

	const done = await saved(
		db,
		[from.row],
		[
			change(db, from.row, { ...base(rest, left), countedAt: null, countedBy: null }),
			db.insert(inventoryItems).values({ ...item, ...base(share, moved) }),
			db
				.insert(inventoryParts)
				.values(link)
				.onConflictDoUpdate({
					target: [inventoryParts.vendorId, inventoryParts.partKey],
					set: { itemId: item.id }
				}),
			logged(db, from.row.id, `Separated ${label} with ${share}`, by, now),
			logged(db, item.id, `Separated from “${from.view.name}” with ${share}`, by, now)
		]
	);
	return done
		? {
				ok: true,
				id: from.row.id,
				notice: `“${found.name}” from ${found.vendor} is its own item again, with ${share}. Count both to be sure.`
			}
		: CHANGED;
}

/** Starts the yearly count; one that is going on is kept. */
export async function startCount(db: DbInstance, { by, now = new Date() }: Who): Promise<void> {
	if (await openCount(db)) return;
	await db.insert(inventoryCounts).values({ startedAt: now, startedBy: by });
}

/** Ends the count. What nobody counted keeps its quantity and its older count date. */
export async function finishCount(db: DbInstance, { by, now = new Date() }: Who): Promise<void> {
	await db
		.update(inventoryCounts)
		.set({ finishedAt: now, finishedBy: by })
		.where(isNull(inventoryCounts.finishedAt));
}
