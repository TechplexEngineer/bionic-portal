import { describe, expect, it } from "vitest";
import { blankDraft, draftTotal, toDraft, visibleDraft, type Draft } from "./review";
import type { Reading } from "./types";

const reading: Reading = {
	type: "order",
	vendor: "AndyMark",
	orderNumber: "S-1018",
	orderDate: "2026-12-18",
	items: [
		{ name: "Belt", sku: "am-S070", qty: 4, unitCents: 1500, flag: "" },
		{ name: "Resistor", sku: "", qty: null, unitCents: 12.34, flag: "Unclear." }
	],
	shippingCents: 1450,
	taxCents: 0,
	discountCents: null,
	totalCents: 7450,
	parcels: [{ carrier: "UPS", trackingNumber: "1Z" }],
	delivered: false
};
const draft = (over: Partial<Draft>): Draft => ({ ...blankDraft(), ...over });
const item = (qty: string, each: string) => ({ name: "x", sku: "", qty, each, flag: "" });

describe("toDraft", () => {
	it("writes amounts the way people type them", () => {
		expect(toDraft(reading)).toMatchObject({
			orderDate: "2026-12-18",
			items: [
				{ qty: "4", each: "15.00" },
				{ qty: "", each: "0.1234", flag: "Unclear." }
			],
			shipping: "14.50",
			tax: "0.00",
			discount: "",
			total: "74.50"
		});
	});
});

describe("draftTotal", () => {
	it("adds up items, shipping and tax, less the discount", () => {
		const given = { items: [item("2", "$10.00")], shipping: "5", tax: "1", discount: "3" };
		expect(draftTotal(draft({ ...given, total: "23.00" }))).toEqual({
			matches: true,
			text: "Adds up to the receipt total, $23.00."
		});
		expect(draftTotal(draft({ ...given, total: "55" }))).toEqual({
			matches: false,
			text: "Adds up to $23.00, but the receipt total is $55.00. That’s off by $32.00."
		});
	});

	it("counts nothing for a quantity that is missing, and asks for a missing total", () => {
		expect(draftTotal(draft({ items: [item("", "5")], total: "5" })).text).toMatch(
			/^Adds up to \$0/
		);
		expect(draftTotal(draft({ items: [item("1", "5")] }))).toEqual({
			matches: false,
			text: "Enter the receipt total to check the items against it."
		});
	});
});

describe("visibleDraft", () => {
	it("drops what the form does not show for the type", () => {
		const full = toDraft(reading);
		expect(visibleDraft(full)).toEqual(full);
		expect(visibleDraft({ ...full, type: "shipping" })).toMatchObject({
			vendor: "AndyMark",
			items: [],
			total: "",
			parcels: full.parcels
		});
		expect(visibleDraft({ ...full, type: "none" })).toEqual({
			...blankDraft(),
			type: "none",
			items: []
		});
	});
});
