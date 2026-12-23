import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import {
	addItem,
	adjustItem,
	countItem,
	editItem,
	finishCount,
	loadItem,
	loadItems,
	mergeItems,
	removeItem,
	separatePart,
	startCount
} from "./inventory";
import { createTestDb } from "./testDb";
import { removeVendor } from "./vendors";

const now = new Date("2026-12-23T17:00:00Z");
const today = "2026-12-23";
const later = (minutes: number) => new Date(now.getTime() + minutes * 6e4);
const who = { by: "Sam Rivera", now };

let db: DbInstance;
let made = 0;
beforeEach(async () => {
	db = createTestDb();
	for (const [id, name] of [
		["am", "AndyMark"],
		["rev", "REV Robotics"]
	]) {
		await db
			.insert(table.orderVendors)
			.values({ id, name, nameKey: name.toLowerCase(), createdAt: now });
	}
});

const order = async (
	vendorId: string,
	items: [name: string, sku: string, qty: number][],
	{ status = "Delivered", date = "2026-12-10" } = {}
) => {
	const id = `o${++made}`;
	await db.insert(table.orders).values({
		id,
		vendorId,
		orderNumber: id,
		orderDate: date,
		status,
		createdAt: now,
		updatedAt: now
	});
	await db
		.insert(table.orderItems)
		.values(items.map(([name, sku, qty], position) => ({ orderId: id, name, sku, qty, position })));
	return id;
};
const list = async () => (await loadItems(db, today)).items;
const only = async () => {
	const items = await list();
	expect(items).toHaveLength(1);
	return items[0];
};
const manual = async (name: string, qty: string, more = {}) => {
	const r = await addItem(db, { name, qty, partNumber: "", location: "", notes: "", ...more }, who);
	if (!r.ok) throw new Error(r.message);
	return r.id;
};

describe("ordered parts", () => {
	it("lists each vendor's part once, with what arrived, what is coming and what is unclear", async () => {
		await order("am", [["Gear", "am-1", 3]]);
		await order("am", [["Gear 20T", "AM1", 4]], { status: "Shipped", date: "2026-12-20" });
		await order("am", [["Gear", "am-1", 5]], { status: "Placed", date: "2026-06-01" });
		await order("rev", [["Gear", "am-1", 1]]);
		const items = await list();
		expect(items).toHaveLength(2);
		expect(items.find((i) => i.parts[0].vendorId === "am")).toMatchObject({
			onHand: 3,
			coming: 4,
			unconfirmed: 5,
			countedDay: null
		});
		expect(await db.select().from(table.inventoryItems)).toEqual([]);
	});
});

describe("counting and using", () => {
	it("starts from the count and adds what arrives after it", async () => {
		await order("am", [["Gear", "am-1", 10]]);
		const coming = await order("am", [["Gear", "am-1", 4]], { status: "Placed" });
		await countItem(db, "am~am1", { qty: "6", note: "two bent" }, who);
		expect(await only()).toMatchObject({ onHand: 6, countedDay: today, countedBy: "Sam Rivera" });

		await db.update(table.orders).set({ status: "Delivered" }).where(eq(table.orders.id, coming));
		expect((await only()).onHand).toBe(10);
		const { id } = await only();
		expect((await loadItem(db, id, today))?.log[0]).toMatchObject({
			did: "Counted 6, was 10",
			note: "two bent",
			by: "Sam Rivera"
		});
	});

	it("does not add old orders whose emails are read after the count", async () => {
		await order("am", [["Gear", "am-1", 10]]);
		await countItem(db, "am~am1", { qty: "6", note: "" }, who);
		await order("am", [["Gear", "am-1", 50]], { date: "2025-01-15" });
		expect((await only()).onHand).toBe(6);
	});

	it("keeps the count when an order turns out not to have arrived", async () => {
		const id = await order("am", [["Gear", "am-1", 10]]);
		await countItem(db, "am~am1", { qty: "6", note: "" }, who);
		await db.update(table.orders).set({ status: "Placed" }).where(eq(table.orders.id, id));
		expect(await only()).toMatchObject({ onHand: 6, coming: 10 });
		await adjustItem(db, "am~am1", { qty: "2", note: "", how: "use" }, who);
		expect((await only()).onHand).toBe(4);
	});

	it("keeps the count when the lines of an order are written again", async () => {
		const id = await order("am", [["Gear", "am-1", 10]]);
		await countItem(db, "am~am1", { qty: "6", note: "" }, who);
		await db.delete(table.orderItems).where(eq(table.orderItems.orderId, id));
		await db
			.insert(table.orderItems)
			.values({ orderId: id, name: "Gear 20T", sku: "AM-1", qty: 10, position: 0 });
		expect((await only()).onHand).toBe(6);
	});

	it("takes and adds, counted or not, but never below zero", async () => {
		await order("am", [["Gear", "am-1", 5]]);
		const r = await adjustItem(db, "am~am1", { qty: "2", note: "", how: "use" }, who);
		expect(r).toMatchObject({ ok: true, notice: "Took 2. 3 of “Gear” on hand." });
		await order("am", [["Gear", "am-1", 5]]);
		expect(await only()).toMatchObject({ onHand: 8, countedDay: null });
		await adjustItem(db, "am~am1", { qty: "1", note: "", how: "add" }, who);
		expect((await only()).onHand).toBe(9);
		expect(await adjustItem(db, "am~am1", { qty: "10", note: "", how: "use" }, who)).toMatchObject({
			status: 400,
			message: "Only 9 on hand. If that is wrong, save a new count."
		});
	});

	it.each(["", "-1", "1.5", "many", "9999999"])("refuses %j as a count", async (qty) => {
		await order("am", [["Gear", "am-1", 5]]);
		expect(await countItem(db, "am~am1", { qty, note: "" }, who)).toMatchObject({ status: 400 });
		expect((await only()).onHand).toBe(5);
	});
});

describe("items added by hand", () => {
	it("are counted from the start", async () => {
		await manual(" Old chain ", "7", { location: "Bin 3" });
		expect(await only()).toMatchObject({
			name: "Old chain",
			onHand: 7,
			location: "Bin 3",
			countedDay: today,
			byHand: true
		});
	});

	it("need a name and a whole number", async () => {
		const blank = { name: " ", qty: "1", partNumber: "", location: "", notes: "" };
		expect(await addItem(db, blank, who)).toMatchObject({ status: 400 });
		expect(await addItem(db, { ...blank, name: "x", qty: "a" }, who)).toMatchObject({
			status: 400
		});
		expect(await list()).toEqual([]);
	});

	it("can be edited, removed and put back", async () => {
		const id = await manual("Chain", "7");
		const details = { name: "Chain #25", partNumber: "C25", location: "Bin 1", notes: "n" };
		await editItem(db, id, details, who);
		expect(await only()).toMatchObject({ ...details, onHand: 7 });
		await removeItem(db, id, true, who);
		expect((await only()).removed).toBe(true);
		await removeItem(db, id, false, who);
		expect((await only()).removed).toBe(false);
	});
});

describe("merging", () => {
	it("adds up both and sends later orders of either part to the same item", async () => {
		await order("am", [["Gear", "am-1", 3]]);
		await order("rev", [["20T gear", "REV-9", 2]]);
		const r = await mergeItems(db, "am~am1", "rev~rev9", who);
		expect(r).toMatchObject({ ok: true });
		expect(await only()).toMatchObject({
			name: "Gear",
			onHand: 5,
			notes: "Also called 20T gear"
		});
		await order("rev", [["20T gear", "rev 9", 10]]);
		expect((await only()).onHand).toBe(15);
		// Both first addresses still lead to it.
		expect((await loadItem(db, "rev~rev9", today))?.item.name).toBe("Gear");
	});

	it("keeps a merge when a part gets its part number later", async () => {
		await order("am", [["Gear", "", 3]]);
		await order("rev", [["20T gear", "REV-9", 2]]);
		await mergeItems(db, "rev~rev9", "am~gear", who);
		await db.update(table.orderItems).set({ sku: "am-1" }).where(eq(table.orderItems.name, "Gear"));
		const item = await only();
		expect(item.onHand).toBe(5);
		expect(item.parts.map((p) => p.key).sort()).toEqual(["am1", "rev9"]);
	});

	it("adds counted stock to stock counted earlier, and keeps the older date", async () => {
		await order("am", [["Gear", "am-1", 10]]);
		await countItem(db, "am~am1", { qty: "4", note: "" }, who);
		const old = await manual("Old gears", "7", { location: "Bin 3" });
		await db
			.update(table.inventoryItems)
			.set({ countedAt: new Date("2025-12-20T17:00:00Z"), countedBy: "Alex" })
			.where(eq(table.inventoryItems.id, old));
		await mergeItems(db, "am~am1", old, who);
		expect(await only()).toMatchObject({
			onHand: 11,
			location: "Bin 3",
			countedDay: "2025-12-20",
			countedBy: "Alex",
			byHand: true
		});
		await order("am", [["Gear", "am-1", 1]]);
		expect((await only()).onHand).toBe(12);
	});

	it("needs counting again when one of them never was", async () => {
		await order("am", [["Gear", "am-1", 10]]);
		const id = await manual("Old gears", "7");
		await mergeItems(db, id, "am~am1", who);
		expect(await only()).toMatchObject({ onHand: 17, countedDay: null });
	});

	it("stays counted when the other one has no stock yet", async () => {
		await order("am", [["Gear", "am-1", 10]], { status: "Placed", date: today });
		const id = await manual("Old gears", "7");
		await mergeItems(db, id, "am~am1", who);
		expect(await only()).toMatchObject({ onHand: 7, coming: 10, countedDay: today });
	});

	it("keeps both histories", async () => {
		const [a, b] = [await manual("A", "1"), await manual("B", "2")];
		await mergeItems(db, a, b, { by: "Jo", now: later(1) });
		const log = (await loadItem(db, a, today))!.log.map((l) => l.did);
		expect(log).toHaveLength(3);
		expect(log[0]).toBe("Merged in “B”, 3 together");
	});

	it("refuses itself, a removed item and one that is gone", async () => {
		const [a, b] = [await manual("A", "1"), await manual("B", "2")];
		expect(await mergeItems(db, a, a, who)).toMatchObject({ status: 400 });
		expect(await mergeItems(db, a, "nope", who)).toMatchObject({ status: 404 });
		await removeItem(db, b, true, who);
		expect(await mergeItems(db, a, b, who)).toMatchObject({ status: 409 });
		expect(await list()).toHaveLength(2);
	});
});

describe("separating", () => {
	it("undoes a merge of parts that were never counted", async () => {
		await order("am", [["Gear", "am-1", 3]]);
		await order("rev", [["20T gear", "REV-9", 2]]);
		await mergeItems(db, "am~am1", "rev~rev9", who);
		await separatePart(db, "am~am1", { vendorId: "rev", key: "rev9" }, who);
		expect((await list()).map((i) => [i.name, i.onHand])).toEqual([
			["20T gear", 2],
			["Gear", 3]
		]);
		await order("rev", [["20T gear", "REV-9", 1]]);
		expect((await list()).map((i) => i.onHand)).toEqual([3, 3]);
	});

	it("shares out counted stock without losing any, and asks for a count", async () => {
		await order("am", [["Gear", "am-1", 3]]);
		await order("rev", [["20T gear", "REV-9", 6]]);
		await mergeItems(db, "am~am1", "rev~rev9", who);
		await countItem(db, "am~am1", { qty: "4", note: "" }, who);
		await separatePart(db, "am~am1", { vendorId: "rev", key: "rev9" }, who);
		expect((await list()).map((i) => [i.name, i.onHand, i.countedDay])).toEqual([
			["20T gear", 4, null],
			["Gear", 0, null]
		]);
	});

	it("refuses the only part of an item", async () => {
		await order("am", [["Gear", "am-1", 3]]);
		await countItem(db, "am~am1", { qty: "3", note: "" }, who);
		expect(await separatePart(db, "am~am1", { vendorId: "am", key: "am1" }, who)).toMatchObject({
			status: 400
		});
	});
});

describe("the annual count", () => {
	it("tracks what is left, and finishing changes no quantity", async () => {
		await order("am", [
			["Gear", "am-1", 3],
			["Belt", "am-2", 2]
		]);
		await order("am", [["Motor", "am-3", 1]], { status: "Placed", date: today });
		await manual("Chain", "7");
		expect((await loadItems(db, today)).count).toBeNull();

		await startCount(db, { by: "Jordan Lee", now: later(1) });
		await startCount(db, { by: "Someone else", now: later(2) });
		expect((await loadItems(db, today)).count).toEqual({
			day: today,
			by: "Jordan Lee",
			done: 0,
			total: 3
		});
		await countItem(db, "am~am1", { qty: "0", note: "" }, { by: "Sam", now: later(3) });
		const { items, count } = await loadItems(db, today);
		expect(count).toMatchObject({ done: 1, total: 3 });
		expect(items.filter((i) => i.toCount).map((i) => i.name)).toEqual(["Belt", "Chain"]);

		await finishCount(db, { by: "Jordan Lee", now: later(4) });
		const after = await loadItems(db, today);
		expect(after.count).toBeNull();
		expect(after.items.map((i) => [i.name, i.onHand])).toEqual([
			["Belt", 2],
			["Chain", 7],
			["Gear", 0],
			["Motor", 0]
		]);
	});
});

it("keeps merged parts when their vendor is merged into another", async () => {
	await order("am", [["Gear", "am-1", 3]]);
	await order("rev", [["20T gear", "REV-9", 2]]);
	await mergeItems(db, "am~am1", "rev~rev9", who);
	const r = await removeVendor(db, { id: "rev", into: "am", by: "Jo" }, now);
	expect(r).toMatchObject({ ok: true, moved: 1 });
	const item = await only();
	expect(item.onHand).toBe(5);
	expect(item.parts.map((p) => p.vendor)).toEqual(["AndyMark", "AndyMark"]);
});
