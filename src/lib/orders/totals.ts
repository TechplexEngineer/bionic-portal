import type { Reading } from "./types";

/** Items − discount + shipping + tax, against the receipt's own total. */
export const checkTotal = (
	reading: Pick<Reading, "items" | "shippingCents" | "taxCents" | "discountCents" | "totalCents">
): { sum: number; total: number | null; matches: boolean } => {
	const items = reading.items.reduce(
		(s, i) => s + Math.round((i.qty ?? 1) * (i.unitCents ?? 0)),
		0
	);
	const sum =
		items - (reading.discountCents ?? 0) + (reading.shippingCents ?? 0) + (reading.taxCents ?? 0);
	return {
		sum,
		total: reading.totalCents,
		matches: reading.totalCents !== null && reading.totalCents === sum
	};
};
