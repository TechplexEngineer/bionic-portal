import { describe, expect, it } from "vitest";
import { checkTotal } from "./totals";

const item = (qty: number, unitCents: number) => ({ name: "x", sku: "", qty, unitCents, flag: "" });
const base = { shippingCents: null, taxCents: null, discountCents: null, totalCents: null };

describe("checkTotal", () => {
	it("matches a receipt with discount, shipping and tax", () => {
		const r = checkTotal({
			items: [item(2, 1420), item(1, 6840)],
			shippingCents: 500,
			taxCents: 300,
			discountCents: 1000,
			totalCents: 9 * 0 + 2840 + 6840 - 1000 + 500 + 300
		});
		expect(r).toEqual({ sum: 9480, total: 9480, matches: true });
	});
	it("handles 100 parts at $0.1234", () => {
		expect(checkTotal({ ...base, items: [item(100, 12.34)], totalCents: 1234 }).matches).toBe(true);
	});
	it("fails when off by $32.00", () => {
		const r = checkTotal({ ...base, items: [item(1, 1000)], totalCents: 1000 + 3200 });
		expect(r.matches).toBe(false);
		expect(r.sum).toBe(1000);
	});
	it("does not match when the receipt has no total", () => {
		expect(checkTotal({ ...base, items: [item(1, 1000)] })).toEqual({
			sum: 1000,
			total: null,
			matches: false
		});
	});
});
