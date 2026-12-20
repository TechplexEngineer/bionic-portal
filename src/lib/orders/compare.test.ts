import { describe, expect, it } from "vitest";
import { compareReading, type OrderSnapshot } from "./compare";
import type { Reading, ReadingItem } from "./types";

const item = (
	name: string,
	sku: string,
	qty: number | null,
	unitCents: number | null
): ReadingItem => ({ name, sku, qty, unitCents, flag: "" });

const NEO = item("NEO Vortex brushless motor", "REV-S652", 2, 9000);
const FLEX = item("SPARK Flex motor controller", "REV-S159", 2, 9000);

const order: OrderSnapshot = {
	orderNumber: "S-1015",
	orderDate: "2026-12-11",
	shippingCents: 0,
	taxCents: 0,
	discountCents: null,
	totalCents: 36000,
	items: [NEO, FLEX]
};
const reading = (patch: Partial<Reading> = {}): Reading => ({
	type: "order",
	vendor: "REV Robotics",
	orderNumber: "S-1015",
	orderDate: "2026-12-11",
	items: [NEO, FLEX],
	shippingCents: 0,
	taxCents: 0,
	discountCents: null,
	totalCents: 36000,
	parcels: [],
	delivered: false,
	...patch
});

describe("compareReading", () => {
	it("finds nothing when they agree, whatever the item order", () => {
		expect(compareReading(order, reading({ items: [FLEX, NEO] }))).toEqual([]);
	});

	it("words the changes like the mockup", () => {
		expect(
			compareReading(order, reading({ items: [NEO, { ...FLEX, qty: 1 }], totalCents: 27000 }))
		).toEqual([
			{ field: "Quantity of SPARK Flex motor controller", now: "2", next: "1" },
			{ field: "Receipt total", now: "$360.00", next: "$270.00" }
		]);
	});

	it("names every other field", () => {
		const changes = compareReading(
			{ ...order, discountCents: 100 },
			reading({
				orderDate: "2026-12-12",
				items: [{ ...NEO, unitCents: 8500 }, FLEX],
				shippingCents: 500,
				taxCents: 25,
				discountCents: 200
			})
		);
		expect(changes).toEqual([
			{ field: "Order date", now: "Dec 11, 2026", next: "Dec 12, 2026" },
			{ field: "Price of NEO Vortex brushless motor", now: "$90.00", next: "$85.00" },
			{ field: "Shipping", now: "$0.00", next: "$5.00" },
			{ field: "Tax", now: "$0.00", next: "$0.25" },
			{ field: "Discount", now: "$1.00", next: "$2.00" }
		]);
	});

	it("ignores blanks on either side", () => {
		const blank = reading({
			orderDate: null,
			items: [item("NEO Vortex brushless motor", "", null, null), FLEX],
			shippingCents: null,
			taxCents: null,
			totalCents: null
		});
		expect(compareReading(order, blank)).toEqual([]);
		expect(compareReading(order, reading({ items: [] }))).toEqual([]);
		expect(compareReading({ ...order, items: [], totalCents: null }, reading())).toEqual([]);
	});

	it("lists items only one side has", () => {
		const belt = item("HTD 5mm timing belt", "am-S070", 1, 1500);
		expect(compareReading(order, reading({ items: [NEO, belt] }))).toEqual([
			{ field: "SPARK Flex motor controller", now: "2", next: "Not in this email" },
			{ field: "HTD 5mm timing belt", now: "Not on the order", next: "1" }
		]);
	});

	it("pairs by part number first, then by name, one to one", () => {
		const renamed = { ...NEO, name: "Motor, Vortex", sku: "rev s652" };
		const noSku = { ...FLEX, name: "Spark FLEX Motor Controller", sku: "" };
		expect(compareReading(order, reading({ items: [renamed, noSku] }))).toEqual([]);
		expect(compareReading(order, reading({ items: [NEO, noSku, noSku] }))).toEqual([
			{ field: "Spark FLEX Motor Controller", now: "Not on the order", next: "2" }
		]);
	});

	it("does not pair two different part numbers because their names are alike", () => {
		const other = { ...FLEX, sku: "REV-S160" };
		expect(compareReading(order, reading({ items: [NEO, other] }))).toHaveLength(2);
	});

	it("does not call a price rounded to the cent a disagreement", () => {
		const resistor = item("Resistor", "DK-1", 100, 12.34);
		expect(
			compareReading(
				{ ...order, items: [resistor] },
				reading({ items: [{ ...resistor, unitCents: 12 }] })
			)
		).toEqual([]);
	});

	it("compares only the order date of a shipping update", () => {
		expect(
			compareReading(
				order,
				reading({ type: "shipping", orderDate: "2026-12-12", items: [NEO], totalCents: 1 })
			)
		).toEqual([{ field: "Order date", now: "Dec 11, 2026", next: "Dec 12, 2026" }]);
		expect(compareReading(order, reading({ type: "none", totalCents: 1 }))).toEqual([]);
	});
});
