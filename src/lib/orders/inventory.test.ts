import { describe, expect, it } from "vitest";
import { comingLine, partsLine, searchItems, similarItems, type ItemView } from "./inventory";

const item = (id: string, name: string, more: Partial<ItemView> = {}): ItemView => ({
	id,
	name,
	partNumber: "",
	location: "",
	notes: "",
	byHand: false,
	onHand: 1,
	coming: 0,
	unconfirmed: 0,
	countedDay: null,
	countedBy: null,
	lastOrdered: null,
	removed: false,
	toCount: false,
	parts: [],
	...more
});
const part = (vendor: string, name: string, sku: string) => ({
	vendorId: vendor,
	key: sku,
	vendor,
	name,
	sku
});

describe("searchItems", () => {
	const items = [
		item("a", "20T gear", { parts: [part("REV Robotics", "20 tooth gear 20DP", "REV-21")] }),
		item("b", "Zip ties", { location: "Bin 12", notes: "Also called cable ties" })
	];
	const ids = (q: string) => searchItems(q, items).map((i) => i.id);

	it("finds by name, any vendor's name or number, location and notes", () => {
		expect(ids("20 tooth gear")).toEqual(["a"]);
		expect(ids("rev-21")).toEqual(["a"]);
		expect(ids("bin 12")).toEqual(["b"]);
		expect(ids("cable")).toEqual(["b"]);
		expect(ids("hydraulics")).toEqual([]);
	});

	it("keeps everything for an empty query", () => {
		expect(ids(" ")).toEqual(["a", "b"]);
	});
});

describe("similarItems", () => {
	it("suggests the same part, but not another size, itself or a removed one", () => {
		const mine = item("a", "1/2 hex bearing flanged");
		const others = [
			mine,
			item("b", "Flanged bearing 1/2 hex"),
			item("c", "Flanged bearing 1/2 hex", { removed: true }),
			item("d", "Radio power module")
		];
		expect(similarItems(mine, others).map((i) => i.id)).toEqual(["b"]);
	});
});

it("writes the lines under an item", () => {
	const gear = item("a", "Gear", {
		partNumber: "G1",
		parts: [part("AndyMark", "Gear", "am-1"), part("REV", "Gear", "")],
		coming: 4,
		unconfirmed: 2
	});
	expect(partsLine(gear)).toBe("G1; AndyMark am-1; REV");
	expect(comingLine(gear)).toBe("4 on the way, 2 not confirmed as arrived");
	expect(comingLine(item("b", "Gear"))).toBe("");
});
