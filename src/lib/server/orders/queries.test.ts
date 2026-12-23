import { beforeEach, describe, expect, it } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { matchRequests } from "$lib/orders/requests";
import { orderKey, vendorKey } from "$lib/orders/text";
import type { Reading } from "$lib/orders/types";
import { createTestDb } from "./testDb";
import { countToReview, loadOrderList, loadParts, loadRequestOrders } from "./queries";

const TODAY = "2026-12-18";
const NOW = new Date("2026-12-18T17:00:00Z");
const base = { older: false, open: null, today: TODAY };

let db: DbInstance;
beforeEach(() => {
	db = createTestDb();
});

const vendorIds = new WeakMap<DbInstance, Map<string, string>>();
async function vendor(name: string) {
	const known = vendorIds.get(db) ?? new Map<string, string>();
	vendorIds.set(db, known);
	if (!known.has(name)) {
		const [row] = await db
			.insert(table.orderVendors)
			.values({ name, nameKey: vendorKey(name), createdAt: NOW })
			.returning();
		known.set(name, row.id);
	}
	return known.get(name)!;
}

type Item = { name: string; sku?: string; qty: number; unitCents?: number | null };
async function addOrder(
	id: string,
	vendorName: string,
	orderDate: string | null,
	items: Item[] = [],
	extra: Partial<typeof table.orders.$inferInsert> = {}
) {
	const number = `S-${id}`;
	await db.insert(table.orders).values({
		id,
		vendorId: await vendor(vendorName),
		orderNumber: number,
		orderKey: orderKey(vendorName, number),
		orderDate,
		createdAt: NOW,
		updatedAt: NOW,
		...extra
	});
	for (const [position, item] of items.entries()) {
		await db.insert(table.orderItems).values({ orderId: id, position, unitCents: null, ...item });
	}
}

const reading = (over: Partial<Reading> = {}): Reading => ({
	type: "order",
	vendor: "AndyMark",
	orderNumber: "",
	orderDate: null,
	items: [],
	shippingCents: null,
	taxCents: null,
	discountCents: null,
	totalCents: null,
	parcels: [],
	delivered: false,
	...over
});
async function addEmail(
	id: string,
	receivedAt: string,
	extra: Partial<typeof table.orderEmails.$inferInsert> = {}
) {
	await db.insert(table.orderEmails).values({
		id,
		gmailId: `g-${id}`,
		fromAddress: "orders@example.com",
		subject: `Subject ${id}`,
		receivedAt: new Date(receivedAt),
		bodyText: "private body",
		status: "Read",
		createdAt: NOW,
		...extra
	});
}
const link = (emailId: string, orderId: string, did: string, applied = true) =>
	db.insert(table.orderEmailLinks).values({ emailId, orderId, did, applied });

const GEAR = { name: "20T 20DP spur gear", sku: "WCP-S020" };

describe("loadParts", () => {
	it("groups one part bought twice, newest first, with the newest name", async () => {
		await addOrder("old", "West Coast Products", "2024-10-14", [
			{ ...GEAR, name: "Old gear name", qty: 2, unitCents: 1299 }
		]);
		await addOrder("new", "West Coast Products", "2026-12-14", [
			{ ...GEAR, sku: "wcp s020", qty: 4, unitCents: 1399 }
		]);
		await addOrder("other", "AndyMark", "2026-12-01", [{ ...GEAR, qty: 1 }]);

		const parts = await loadParts(db);
		expect(parts).toHaveLength(2);
		expect(parts[0]).toMatchObject({
			name: GEAR.name,
			sku: "wcp s020",
			vendor: "West Coast Products",
			purchases: [
				{ orderId: "new", date: "2026-12-14", qty: 4, unitCents: 1399 },
				{ orderId: "old", date: "2024-10-14", qty: 2, unitCents: 1299 }
			]
		});
		expect(parts[1].vendor).toBe("AndyMark");
	});

	it("puts the purchase of an undated order where its first email belongs", async () => {
		await addOrder("old", "AndyMark", "2026-01-01", [{ name: "Belt", qty: 1 }]);
		await addOrder("undated", "AndyMark", null, [{ name: "Belt", qty: 2 }]);
		await addEmail("e1", "2026-12-10T15:00:00Z");
		await link("e1", "undated", "x");
		const [belt] = await loadParts(db);
		expect(belt.purchases.map((p) => [p.orderId, p.date])).toEqual([
			["undated", "2026-12-10"],
			["old", "2026-01-01"]
		]);
	});

	it("adds up one part listed twice on an order and puts undated orders last", async () => {
		await addOrder("undated", "AndyMark", null, [{ name: "Belt", qty: 1 }]);
		await addOrder("dated", "AndyMark", "2026-01-01", [
			{ name: "Belt", qty: 2, unitCents: null },
			{ name: "belt", qty: 3, unitCents: 500 }
		]);
		const [belt] = await loadParts(db);
		expect(belt.purchases).toEqual([
			{ orderId: "dated", date: "2026-01-01", qty: 5, unitCents: 500 },
			{ orderId: "undated", date: null, qty: 1, unitCents: null }
		]);
	});
});

describe("loadOrderList", () => {
	it("lists newest first with the group and shown status of each order", async () => {
		await addOrder("delivered", "AndyMark", "2026-11-16", [], { status: "Delivered" });
		await addOrder("placed", "McMaster-Carr", "2026-12-17");
		await addOrder("quiet", "DigiKey", "2026-12-02");
		await addOrder("lost", "DigiKey", "2026-06-02");
		const { orders, hasOlder } = await loadOrderList(db, base);
		expect(orders.map((o) => [o.id, o.shown, o.group])).toEqual([
			["placed", "Placed", "Not here yet"],
			["quiet", "Unknown", "Not here yet"],
			["delivered", "Delivered", "Delivered"],
			["lost", "Unknown", "No delivery update"]
		]);
		expect(orders.map((o) => o.canMarkArrived)).toEqual([true, true, false, true]);
		expect(hasOlder).toBe(false);
	});

	it("hides a 13-month-old order until older orders or that order are asked for", async () => {
		await addOrder("recent", "AndyMark", "2025-12-18");
		await addOrder("old", "AndyMark", "2025-11-18");
		const ids = async (over: object) => {
			const list = await loadOrderList(db, { ...base, ...over });
			return [list.orders.map((o) => o.id), list.hasOlder];
		};
		expect(await ids({})).toEqual([["recent"], true]);
		expect(await ids({ older: true })).toEqual([["recent", "old"], false]);
		expect(await ids({ open: "old" })).toEqual([["recent", "old"], false]);
		expect(await ids({ open: "nothing" })).toEqual([["recent"], true]);
	});

	it("places an undated order by the New York day of its first email", async () => {
		// 11:30 pm on Dec 17, 2025 in New York is one day too old; half an hour later is not.
		await addOrder("justOld", "AndyMark", null);
		await addEmail("e1", "2025-12-18T04:30:00Z");
		await link("e1", "justOld", "x");
		await addOrder("justIn", "AndyMark", null);
		await addEmail("e2", "2025-12-18T05:00:00Z");
		await link("e2", "justIn", "x");
		await addEmail("e3", "2026-12-18T05:00:00Z");
		await link("e3", "justIn", "x");
		await addOrder("dated", "AndyMark", "2026-01-01");
		const { orders, hasOlder } = await loadOrderList(db, base);
		expect(orders.map((o) => [o.id, o.date, o.group])).toEqual([
			["dated", "2026-01-01", "No delivery update"],
			["justIn", "2025-12-18", "No delivery update"]
		]);
		expect(hasOlder).toBe(true);
		const all = await loadOrderList(db, { ...base, older: true });
		expect(all.orders.map((o) => o.id)).toEqual(["dated", "justIn", "justOld"]);
	});

	it("shows the receipt total, else the sum of the items when every price is known", async () => {
		const items = [
			{ name: "Wire", sku: "W1", qty: 100, unitCents: 12.34 },
			{ name: "Nut", qty: 2, unitCents: 685 }
		];
		await addOrder("c", "DigiKey", "2026-12-17", items, { totalCents: 5000 });
		await addOrder("b", "DigiKey", "2026-12-16", items);
		await addOrder("a", "DigiKey", "2026-12-15", [...items, { name: "Mystery", qty: 1 }]);
		const { orders } = await loadOrderList(db, base);
		expect(orders.map((o) => o.totalCents)).toEqual([5000, 1234 + 1370, null]);
		expect(orders.map((o) => o.summary)).toEqual([
			"Wire + 1 more",
			"Wire + 1 more",
			"Wire + 2 more"
		]);
		expect(orders[1].items[0]).toEqual({
			name: "Wire",
			sku: "W1",
			qty: 100,
			unitCents: 12.34,
			totalCents: 1234
		});
	});

	it("describes every parcel and only links to web addresses", async () => {
		await addOrder("o", "AndyMark", "2026-12-14", [], { status: "Shipped" });
		const parcel = (carrier: string, n: string, extra: object) =>
			db.insert(table.orderParcels).values({
				orderId: "o",
				carrier,
				trackingNumber: n,
				trackingKey: n.toLowerCase(),
				createdAt: new Date(NOW.getTime() + Number(n.slice(-1))),
				carrierUpdatedAt: NOW,
				...extra
			});
		await parcel("UPS", "1Z9991", { status: "in_transit", estDelivery: "2026-12-21" });
		await parcel("OnTrac", "C1234567892", { publicUrl: "https://track.example.com/x" });
		await parcel("", "C1234567893", { publicUrl: "javascript:alert(1)" });
		const [order] = (await loadOrderList(db, base)).orders;
		expect(order.parcels).toEqual([
			{
				label: "UPS …1Z9991",
				url: "https://www.ups.com/track?tracknum=1Z9991",
				note: "In transit, due Mon, Dec 21"
			},
			{
				label: "OnTrac …567892",
				url: "https://track.example.com/x",
				note: "Waiting for the carrier"
			},
			{ label: "Parcel …567893", url: null, note: "Waiting for the carrier" }
		]);
		expect(order.note).toBe("");
	});

	it.each(["Placed", "Shipped"])(
		"lets a %s order be marked as arrived whatever its parcel says",
		async (status) => {
			await addOrder("o", "AndyMark", "2026-12-11", [], { status });
			await db.insert(table.orderParcels).values({
				orderId: "o",
				carrier: "UPS",
				trackingNumber: "1Z9991",
				trackingKey: "1z9991",
				status: "in_transit",
				createdAt: NOW,
				carrierUpdatedAt: NOW
			});
			const [order] = (await loadOrderList(db, base)).orders;
			expect(order).toMatchObject({
				shown: status,
				canMarkArrived: true,
				canUndoArrived: false
			});

			await db.update(table.orders).set({ status: "Delivered", arrivedBy: "Maya" });
			const [arrived] = (await loadOrderList(db, base)).orders;
			expect(arrived).toMatchObject({
				group: "Delivered",
				note: "Arrived, marked by Maya",
				canMarkArrived: false,
				canUndoArrived: true
			});
		}
	);

	it("tells the order's email history, its receipt and the email to correct", async () => {
		await addOrder("o", "AndyMark", "2026-12-11");
		await addEmail("e1", "2026-12-11T15:00:00Z", { readings: [reading()] });
		await addEmail("e2", "2026-12-12T03:00:00Z", {
			readings: [reading()],
			status: "Corrected",
			reviewedBy: "Jordan Lee"
		});
		await addEmail("e3", "2026-12-13T15:00:00Z", { readings: [reading({ type: "shipping" })] });
		await addEmail("e4", "2026-12-14T15:00:00Z", { readings: [reading()], status: "Reviewed" });
		await link("e3", "o", "Added the UPS tracking number");
		await link("e1", "o", "Created the order with 2 items");
		await link("e2", "o", "Updated the order");
		await link("e4", "o", "Kept the order as it was", false);
		for (const [id, emailId, contentType] of [
			["a1", "e1", "application/pdf"],
			["a2", "e2", "image/png"],
			["a4", "e4", "application/pdf"]
		]) {
			await db
				.insert(table.orderEmailAttachments)
				.values({ id, emailId, contentType, filename: id, size: 1, r2Key: id });
		}

		const load = async (viewer?: { isAdmin: boolean; name: string }) =>
			(await loadOrderList(db, { ...base, viewer })).orders[0];
		const order = await load({ isAdmin: true, name: "Jordan Lee" });
		expect(order.emails).toEqual([
			{
				id: "e1",
				day: "2026-12-11",
				subject: "Subject e1",
				did: "Created the order with 2 items"
			},
			{
				id: "e2",
				day: "2026-12-11",
				subject: "Subject e2",
				did: "Updated the order, corrected by you"
			},
			{ id: "e3", day: "2026-12-13", subject: "Subject e3", did: "Added the UPS tracking number" },
			{ id: "e4", day: "2026-12-14", subject: "Subject e4", did: "Kept the order as it was" }
		]);
		expect(order.correctEmailId).toBe("e2");
		expect(order.receipt).toEqual({ emailId: "e1", attachmentId: "a1" });
		expect(JSON.stringify(order)).not.toContain("private body");

		const other = await load({ isAdmin: true, name: "Alex Chen" });
		expect(other.emails[1].did).toBe("Updated the order, corrected by Jordan Lee");
		expect((await load()).emails[1].did).toBe("Updated the order, corrected by an admin");
	});

	it("shows an email that waits for review on the order it disagrees with", async () => {
		await addOrder("1015", "REV Robotics", "2026-12-11");
		await addEmail("wait", "2026-12-17T15:00:00Z", {
			status: "Needs review",
			result: "Order S-1015: quantity and total changed",
			readings: [reading({ vendor: "REV Robotics, Inc.", orderNumber: "#s-1015" })]
		});
		const did = async (isAdmin: boolean) =>
			(await loadOrderList(db, { ...base, viewer: { isAdmin, name: "x" } })).orders[0].emails[0]
				.did;
		expect(await did(true)).toBe("Waiting for your review: quantity and total changed");
		expect(await did(false)).toBe("Waiting for an admin: quantity and total changed");
	});

	it("loads many orders with a handful of queries and few bound values", async () => {
		for (let n = 0; n < 150; n++) await addOrder(`n${n}`, "AndyMark", "2026-12-01");
		const client = (db as unknown as { $client: { prepare: (sql: string) => unknown } }).$client;
		const seen: string[] = [];
		const prepare = client.prepare.bind(client);
		client.prepare = (sql: string) => {
			seen.push(sql);
			return prepare(sql);
		};
		expect((await loadOrderList(db, base)).orders).toHaveLength(150);
		expect(seen.length).toBeLessThanOrEqual(8);
		expect(Math.max(...seen.map((s) => s.split("?").length - 1))).toBeLessThan(100);
	});
});

describe("countToReview", () => {
	it("counts emails that need a person", async () => {
		expect(await countToReview(db)).toBe(0);
		for (const [i, status] of ["Needs review", "Couldn’t read", "Read", "New"].entries()) {
			await addEmail(`e${i}`, "2026-12-17T15:00:00Z", { status });
		}
		expect(await countToReview(db)).toBe(2);
	});
});

describe("loadRequestOrders", () => {
	it("uses the New York day of the first email for an order without a date", async () => {
		await addOrder("early", "AndyMark", null, [{ ...GEAR, qty: 1 }]);
		await addEmail("e1", "2026-12-10T04:59:00Z");
		await link("e1", "early", "x");
		await addOrder("on", "AndyMark", null, [{ ...GEAR, qty: 1 }]);
		await addEmail("e2", "2026-12-12T15:00:00Z");
		await addEmail("e3", "2026-12-10T05:00:00Z");
		await link("e2", "on", "x");
		await link("e3", "on", "x");
		await addOrder("dated", "AndyMark", "2026-12-11", [{ ...GEAR, qty: 1 }]);
		const found = await loadRequestOrders(db, "2026-12-10");
		expect(found.map((o) => [o.id, o.date, o.lines.length])).toEqual([
			["on", "2026-12-10", 1],
			["dated", "2026-12-11", 1]
		]);
		// Nothing is stored: a later receipt with the real date must not look like a disagreement.
		expect((await db.select().from(table.orders)).map((o) => o.orderDate)).toContain(null);
	});

	it("gives dated orders since a day, ready for matching", async () => {
		await addOrder("before", "AndyMark", "2026-12-01", [{ ...GEAR, qty: 9 }]);
		await addOrder("on", "AndyMark", "2026-12-10", [{ ...GEAR, qty: 2 }]);
		await addOrder("after", "AndyMark", "2026-12-12", []);
		await addOrder("undated", "AndyMark", null, [{ ...GEAR, qty: 9 }]);
		const orders = await loadRequestOrders(db, "2026-12-10");
		expect(orders).toEqual([
			{
				id: "on",
				vendor: "AndyMark",
				orderNumber: "S-on",
				date: "2026-12-10",
				lines: [{ key: "wcps020", ...GEAR, qty: 2 }]
			},
			{ id: "after", vendor: "AndyMark", orderNumber: "S-after", date: "2026-12-12", lines: [] }
		]);
		const request = {
			id: "q",
			item: "gear",
			qty: 2,
			vendor: "AndyMark",
			part: "WCP-S020",
			url: "",
			requestedOn: "2026-12-10",
			markedBy: null,
			confirmedLine: null,
			rejectedLines: []
		};
		expect(matchRequests([request], orders).get("q")).toMatchObject({ got: 2, want: 2 });
	});
});
