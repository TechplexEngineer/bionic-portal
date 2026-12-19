import type { DbInstance } from "$lib/server/db";
import { orderItems } from "$lib/server/db/schema";
import { pairItems } from "$lib/orders/compare";
import type { Reading } from "$lib/orders/types";
import { inChunks } from "./batch";

type Statement = PromiseLike<unknown>;

/** Items worth saving: the form can send empty rows. */
export const filledItems = (reading: Reading) =>
	reading.items
		.map((i) => ({ ...i, name: i.name.trim() || i.sku.trim(), sku: i.sku.trim() }))
		.filter((i) => i.name);
export type ItemRow = { name: string; sku: string; qty: number; unitCents: number | null };
export const itemRows = (reading: Reading): ItemRow[] =>
	filledItems(reading).map(({ name, sku, qty, unitCents }) => ({
		name,
		sku,
		qty: qty ?? 1,
		unitCents
	}));

/** The reading's items, with what they leave blank taken from the order's. */
export const itemsOver = (current: ItemRow[], reading: Reading): ItemRow[] => {
	const given = filledItems(reading);
	if (!given.length) return current;
	const pairs = pairItems(current, given);
	return itemRows(reading).map((row, j) => {
		const stored = current[pairs.find((p) => p[1] === j)?.[0] ?? -1];
		if (!stored) return row;
		return {
			name: row.name,
			sku: row.sku || stored.sku,
			qty: given[j].qty ?? stored.qty,
			unitCents: row.unitCents ?? stored.unitCents
		};
	});
};

export const insertItems = (
	db: DbInstance,
	orderId: string,
	rows: ItemRow[],
	start = 0
): Statement[] =>
	inChunks(
		rows.map((row, n) => ({ ...row, orderId, position: start + n })),
		12
	).map((chunk) => db.insert(orderItems).values(chunk));

export const sameItems = (a: ItemRow[], b: ItemRow[]) =>
	a.length === b.length &&
	a.every(
		(x, n) =>
			x.name === b[n].name &&
			x.sku === b[n].sku &&
			x.qty === b[n].qty &&
			x.unitCents === b[n].unitCents
	);

/** These items, with only their blanks filled from the reading's. */
export const itemsUnder = (rows: ItemRow[], reading: Reading): ItemRow[] => {
	const given = filledItems(reading);
	const pairs = pairItems(rows, given);
	return rows.map((row, i) => {
		const other = given[pairs.find((p) => p[0] === i)?.[1] ?? -1];
		return other
			? { ...row, sku: row.sku || other.sku, unitCents: row.unitCents ?? other.unitCents }
			: row;
	});
};

/**
 * A blank part number of an email that never had one says nothing: the order's may come from
 * another email. One the email had before was cleared on purpose.
 */
export const keepPartNumbers = (
	current: ItemRow[],
	rows: ItemRow[],
	before: ItemRow[]
): ItemRow[] => {
	const now = pairItems(current, rows);
	const had = pairItems(before, rows);
	return rows.map((row, j) => {
		if (row.sku || before[had.find((p) => p[1] === j)?.[0] ?? -1]?.sku) return row;
		return { ...row, sku: current[now.find((p) => p[1] === j)?.[0] ?? -1]?.sku ?? "" };
	});
};
