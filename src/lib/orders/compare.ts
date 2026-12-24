import { formatCents, shortDate } from "./format";
import { compactKey, scoreText } from "./text";
import type { Reading } from "./types";

export type SnapshotItem = {
	name: string;
	sku: string;
	qty: number | null;
	unitCents: number | null;
};
export type OrderSnapshot = {
	orderNumber: string | null;
	orderDate: string | null;
	shippingCents: number | null;
	taxCents: number | null;
	discountCents: number | null;
	totalCents: number | null;
	items: SnapshotItem[];
};
export type Change = { field: string; now: string; next: string };

export const MONEY_FIELDS = [
	["shippingCents", "Shipping"],
	["taxCents", "Tax"],
	["discountCents", "Discount"],
	["totalCents", "Receipt total"]
] as const;

const NOT_ON_ORDER = "Not on the order";
const NOT_IN_EMAIL = "Not in this email";
const SAME_NAME = 0.85;

const itemScore = (a: SnapshotItem, b: SnapshotItem): number => {
	const [skuA, skuB] = [compactKey(a.sku), compactKey(b.sku)];
	// Two different part numbers are two different parts, however alike their names are.
	if (skuA && skuB) return skuA === skuB ? 2 : 0;
	// Both ways, so "Kraken X60" is not taken for "Kraken X60 mounting plate".
	const score = Math.min(scoreText(a.name, b.name), scoreText(b.name, a.name));
	return score >= SAME_NAME ? score : 0;
};

/** Pairs items one to one, best match first. Returns [index in `now`, index in `next`]. */
export const pairItems = (now: SnapshotItem[], next: SnapshotItem[]): [number, number][] => {
	const options = now
		.flatMap((a, i) =>
			next.map((b, j) => ({ i, j, score: itemScore(a, b), sameQty: a.qty === b.qty }))
		)
		.filter((o) => o.score > 0)
		.sort((x, y) => y.score - x.score || Number(y.sameQty) - Number(x.sameQty));
	const pairs: [number, number][] = [];
	for (const { i, j } of options) {
		if (!pairs.some(([a, b]) => a === i || b === j)) pairs.push([i, j]);
	}
	return pairs.sort((x, y) => x[0] - y[0]);
};

/** Item disagreements; a side with no items at all is a blank, not a disagreement. */
export const compareItems = (now: SnapshotItem[], next: SnapshotItem[]): Change[] => {
	if (!now.length || !next.length) return [];
	const changes: Change[] = [];
	const pairs = pairItems(now, next);
	const count = (item: SnapshotItem) => String(item.qty ?? 1);
	now.forEach((a, i) => {
		const pair = pairs.find((p) => p[0] === i);
		if (!pair) {
			changes.push({ field: a.name, now: count(a), next: NOT_IN_EMAIL });
			return;
		}
		const b = next[pair[1]];
		if (a.qty !== null && b.qty !== null && a.qty !== b.qty) {
			changes.push({ field: `Quantity of ${a.name}`, now: String(a.qty), next: String(b.qty) });
		}
		// Receipts round fractions of a cent, which is not a disagreement.
		if (a.unitCents !== null && b.unitCents !== null && Math.abs(a.unitCents - b.unitCents) > 0.5) {
			changes.push({
				field: `Price of ${a.name}`,
				now: formatCents(a.unitCents),
				next: formatCents(b.unitCents)
			});
		}
	});
	next.forEach((b, j) => {
		if (!pairs.some((p) => p[1] === j)) {
			changes.push({ field: b.name, now: NOT_ON_ORDER, next: count(b) });
		}
	});
	return changes;
};

/** Two readings of one email about the same order: the items of both, the rest of the first. */
export const combineReadings = (a: Reading, b: Reading): Reading => {
	const [first, next] = a.type === "order" ? [a, b] : [b, a];
	const more =
		!first.items.length || compareItems(first.items, next.items).length ? next.items : [];
	return { ...first, items: [...first.items, ...more] };
};

// No "this year" to compare with, so the year is always shown.
const fullDate = (date: string) => shortDate(date, "0000-01-01");

/**
 * Where an email really disagrees with the order. Blanks on either side are not disagreements, and a
 * shipping update never disagrees: its date is often the day it shipped, and it can list only a part.
 */
export const compareReading = (order: OrderSnapshot, reading: Reading): Change[] => {
	if (reading.type !== "order") return [];
	const changes: Change[] = [];
	if (order.orderDate && reading.orderDate && order.orderDate !== reading.orderDate) {
		changes.push({
			field: "Order date",
			now: fullDate(order.orderDate),
			next: fullDate(reading.orderDate)
		});
	}
	changes.push(...compareItems(order.items, reading.items));
	for (const [key, field] of MONEY_FIELDS) {
		const [now, next] = [order[key], reading[key]];
		if (now !== null && next !== null && now !== next) {
			changes.push({ field, now: formatCents(now), next: formatCents(next) });
		}
	}
	return changes;
};

/** The kinds of change, for a short line: ["quantity", "total"]. */
export const changedKinds = (changes: Change[]): string[] => [
	...new Set(
		changes.map(({ field, now, next }) => {
			if (now === NOT_ON_ORDER || next === NOT_IN_EMAIL) return "items";
			if (field.startsWith("Quantity of ")) return "quantity";
			if (field.startsWith("Price of ")) return "price";
			return field === "Receipt total" ? "total" : field.toLowerCase();
		})
	)
];
