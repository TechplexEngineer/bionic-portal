import { scoreText } from "./text";

/** One vendor's part that belongs to an item. */
export type ItemPart = { vendorId: string; key: string; vendor: string; name: string; sku: string };

export type ItemView = {
	/** A stored item's id, or `<vendorId>~<part key>` for an ordered part nobody has touched. */
	id: string;
	name: string;
	partNumber: string;
	location: string;
	notes: string;
	byHand: boolean;
	onHand: number;
	/** Ordered and on its way. */
	coming: number;
	/** Ordered long ago, with no word of its arrival. */
	unconfirmed: number;
	countedDay: string | null;
	countedBy: string | null;
	lastOrdered: string | null;
	removed: boolean;
	/** Still to do in the count that is going on. */
	toCount: boolean;
	parts: ItemPart[];
};

export type CountProgress = { day: string; by: string; done: number; total: number };

const FOUND = 0.5;
const ALIKE = 0.6;

const words = (item: ItemView) =>
	[
		item.name,
		item.partNumber,
		item.location,
		item.notes,
		...item.parts.flatMap((p) => [p.name, p.sku, p.vendor])
	].join(" ");

/** Items that look like the query, best match first. An empty query keeps them all as they are. */
export const searchItems = (query: string, items: ItemView[]): ItemView[] => {
	if (!query.trim()) return items;
	return items
		.map((item) => ({ item, score: scoreText(query, words(item)) }))
		.filter((r) => r.score >= FOUND)
		.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
		.map((r) => r.item);
};

/** Other items that may be the same part, for a person to decide. Best match first. */
export const similarItems = (item: ItemView, items: ItemView[], limit = 5): ItemView[] => {
	const names = (i: ItemView) => [...new Set([i.name, ...i.parts.map((p) => p.name)])];
	// Both ways, so a short name does not match every longer one that has its words.
	const alike = (a: string, b: string) => (scoreText(a, b) + scoreText(b, a)) / 2;
	const mine = names(item);
	return items
		.filter((other) => other.id !== item.id && !other.removed)
		.map((other) => ({
			other,
			score: Math.max(...names(other).flatMap((b) => mine.map((a) => alike(a, b))))
		}))
		.filter((r) => r.score >= ALIKE)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((r) => r.other);
};

/** "AndyMark am-1234; REV Robotics", or the part number typed for an item added by hand. */
export const partsLine = (item: ItemView): string =>
	[item.partNumber, ...item.parts.map((p) => [p.vendor, p.sku].filter(Boolean).join(" "))]
		.filter(Boolean)
		.join("; ");

/** What is not on the shelf yet: "4 on the way, 2 not confirmed as arrived". */
export const comingLine = (item: ItemView): string =>
	[
		item.coming && `${item.coming} on the way`,
		item.unconfirmed && `${item.unconfirmed} not confirmed as arrived`
	]
		.filter(Boolean)
		.join(", ");

/** The address of an item's page. */
export const itemUrl = (id: string): string => `/orders/items/${encodeURIComponent(id)}`;
