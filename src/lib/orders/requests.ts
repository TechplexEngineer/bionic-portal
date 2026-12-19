import { compactKey, itemKey, scoreText, vendorKey } from "./text";

export type RequestInput = {
	id: string;
	item: string;
	qty: number;
	vendor: string;
	part: string;
	url: string;
	requestedOn: string;
	markedBy: string | null;
	confirmedLine: string | null;
	rejectedLines: string[];
};
export type OrderInput = {
	id: string;
	vendor: string;
	orderNumber: string | null;
	date: string | null;
	lines: { key: string; name: string; sku: string; qty: number }[];
};
export type RequestMatch = {
	got: number;
	want: number;
	orders: { id: string; lineKey: string }[];
	maybe?: { lineKey: string; name: string; sku: string; orderId: string; qty: number };
};

export const lineKey = (orderId: string, item: { sku: string; name: string }): string =>
	`${orderId}:${itemKey(item)}`;

/** What a line may be saved under: its key, and the one it had before its part number was known. */
const lineKeys = (orderId: string, item: { sku: string; name: string }): string[] => [
	...new Set([lineKey(orderId, item), lineKey(orderId, { sku: "", name: item.name })])
];

type Line = OrderInput["lines"][number];
/**
 * An order's lines by key: those with the same key are one, quantities add up and the first names
 * it. `saved` has the keys an answer about the line may be stored under. Each key belongs to one
 * line only, so an answer never counts twice: the line that has it as its own, else the first.
 */
export const orderLines = (
	order: Pick<OrderInput, "id" | "lines">
): (Line & { saved: string[] })[] => {
	const merged = new Map<string, Line & { saved: string[] }>();
	for (const l of order.lines) {
		const keys = lineKeys(order.id, l);
		const have = merged.get(keys[0]);
		if (have) {
			have.qty += l.qty;
			have.saved.push(...keys);
		} else merged.set(keys[0], { ...l, saved: keys });
	}
	const taken = new Set(merged.keys());
	return [...merged].map(([key, l]) => {
		const saved = [...new Set(l.saved)].filter((k) => k === key || !taken.has(k));
		saved.forEach((k) => taken.add(k));
		return { ...l, saved };
	});
};

const byDate = (a: string | null, b: string | null) =>
	a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;

/**
 * Give each ordered line to the oldest matching requests first. A part number and vendor match (or a
 * line an admin confirmed) counts by itself; a match on wording alone is only a suggestion. Requests
 * marked ordered by hand take nothing, a rejected line never matches that request again, and an
 * order dated before the request, or with no date, does not count. Requests made on the same day are
 * served in the order they were passed in.
 */
export const matchRequests = (
	requests: RequestInput[],
	orders: OrderInput[]
): Map<string, RequestMatch> => {
	const out = new Map<string, RequestMatch>();
	const left = new Map<string, number>();
	const sortedOrders = orders
		.map((o) => {
			return { ...o, lines: orderLines(o) };
		})
		.sort((a, b) => byDate(a.date, b.date));
	const wanted = requests
		.filter((q) => q.markedBy === null)
		.sort((a, b) => byDate(a.requestedOn, b.requestedOn));

	for (const sure of [true, false]) {
		for (const q of wanted) {
			const found = out.get(q.id);
			if (found && (found.got || !sure)) continue;
			const want = Number.isInteger(q.qty) && q.qty > 0 ? q.qty : 1;
			for (const o of sortedOrders) {
				if (o.date === null || o.date < q.requestedOn) continue;
				for (const line of o.lines) {
					const lk = lineKey(o.id, line);
					if (q.rejectedLines.some((k) => line.saved.includes(k))) continue;
					const free = left.get(lk) ?? line.qty;
					if (free <= 0) continue;
					const exact =
						(q.confirmedLine !== null && line.saved.includes(q.confirmedLine)) ||
						(!!q.part &&
							compactKey(q.part) === compactKey(line.sku) &&
							vendorKey(q.vendor) === vendorKey(o.vendor));
					if (sure && exact) {
						const m = out.get(q.id) ?? { got: 0, want, orders: [] };
						out.set(q.id, m);
						const take = Math.min(free, want - m.got);
						if (take > 0) {
							m.got += take;
							left.set(lk, free - take);
							m.orders.push({ id: o.id, lineKey: lk });
						}
					} else if (
						!sure &&
						!q.part &&
						!q.url &&
						!out.has(q.id) &&
						(!q.vendor || vendorKey(q.vendor) === vendorKey(o.vendor)) &&
						scoreText(q.item, line.name) >= 0.7
					) {
						out.set(q.id, {
							got: 0,
							want,
							orders: [],
							maybe: { lineKey: lk, name: line.name, sku: line.sku, orderId: o.id, qty: line.qty }
						});
					}
				}
			}
		}
	}
	return out;
};
