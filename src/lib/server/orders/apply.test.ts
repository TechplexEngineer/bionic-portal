import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as table from "$lib/server/db/schema";
import type { DbInstance } from "$lib/server/db";
import type { Reading, ReadingItem } from "$lib/orders/types";
import { applyReadings, findDoubt, keepOrder } from "./apply";
import { loadOrder } from "./store";
import { createTestDb } from "./testDb";

const now = new Date("2026-12-19T12:00:00Z");
const item = (
	name: string,
	sku: string,
	qty: number | null,
	unitCents: number | null,
	flag = ""
): ReadingItem => ({ name, sku, qty, unitCents, flag });
const NEO = item("NEO Vortex brushless motor", "REV-S652", 2, 9000);
const FLEX = item("SPARK Flex motor controller", "REV-S159", 2, 9000);
const UPS = { carrier: "UPS", trackingNumber: "1Z999AA10123456784" };
const FEDEX = { carrier: "FedEx", trackingNumber: "7777 1234" };

const blank: Reading = {
	type: "order",
	vendor: "REV Robotics",
	orderNumber: "S-1015",
	orderDate: null,
	items: [],
	shippingCents: null,
	taxCents: null,
	discountCents: null,
	totalCents: null,
	parcels: [],
	delivered: false
};
const confirmation = (patch: Partial<Reading> = {}): Reading => ({
	...blank,
	orderDate: "2026-12-11",
	items: [NEO, FLEX],
	shippingCents: 0,
	taxCents: 0,
	totalCents: 36000,
	...patch
});
const shipping = (patch: Partial<Reading> = {}): Reading => ({
	...blank,
	type: "shipping",
	parcels: [UPS],
	...patch
});

let db: DbInstance;
let count = 0;
beforeEach(() => {
	db = createTestDb();
});

async function addEmail(readings: Reading[] = [], fromAddress = "orders@revrobotics.com") {
	const [email] = await db
		.insert(table.orderEmails)
		.values({
			gmailId: `g${count++}`,
			fromAddress,
			subject: "Order",
			receivedAt: now,
			bodyText: "",
			readings,
			createdAt: now
		})
		.returning();
	return email;
}
/** Applies to a new email (or the given one) and stores the readings, as the callers do. */
async function apply(
	readings: Reading[],
	mode: "fill" | "replace" = "fill",
	email?: { id: string; fromAddress: string }
) {
	const target = email ?? (await addEmail());
	const done = await applyReadings(db, target, readings, mode);
	await db.update(table.orderEmails).set({ readings }).where(eq(table.orderEmails.id, target.id));
	return { ...done, email: target };
}
const allOrders = async () => {
	const rows = await db
		.select({ id: table.orders.id })
		.from(table.orders)
		.orderBy(table.orders.orderNumber);
	return Promise.all(rows.map(async (r) => (await loadOrder(db, r.id))!));
};
const onlyOrder = async () => {
	const found = await allOrders();
	expect(found).toHaveLength(1);
	return found[0];
};
const links = () => db.select().from(table.orderEmailLinks);

describe("filling", () => {
	it("creates an order, then finds nothing new in its receipt", async () => {
		const first = await apply([confirmation()]);
		expect(first.did).toEqual(["Created the order with 2 items"]);
		expect(first.result).toBe("New order S-1015: 2 items, $360.00");
		const before = await onlyOrder();
		expect(before).toMatchObject({
			orderNumber: "S-1015",
			orderKey: "revrobotics/s1015",
			status: "Placed",
			vendor: { name: "REV Robotics", emailSources: "revrobotics.com" }
		});
		expect(before.items.map((i) => [i.name, i.qty])).toEqual([
			[NEO.name, 2],
			[FLEX.name, 2]
		]);

		const receipt = confirmation({ vendor: "rev robotics", orderNumber: "#s-1015" });
		expect(await findDoubt(db, [receipt])).toBeNull();
		const second = await apply([receipt]);
		expect(second.did).toEqual(["Nothing new"]);
		expect(second.result).toBe("Order S-1015: nothing new");
		expect(second.orderIds).toEqual(first.orderIds);
		expect(await onlyOrder()).toEqual(before);
		expect((await links()).map((l) => [l.did, l.applied])).toEqual([
			["Created the order with 2 items", true],
			["Nothing new", true]
		]);
	});

	it("changes nothing when the same email is applied again", async () => {
		const { email } = await apply([confirmation()]);
		const before = [await onlyOrder(), await links()];
		await apply([confirmation()], "fill", email);
		expect([await onlyOrder(), await links()]).toEqual(before);
	});

	it("keeps one order when the shipping email comes first", async () => {
		const first = await apply([shipping()]);
		expect(first.did).toEqual(["Created the order", "Added the UPS tracking number"]);
		expect(first.result).toBe("New order S-1015: added UPS tracking number");
		const second = await apply([confirmation()]);
		expect(second.did).toContain("Added 2 items");
		expect(second.did).toContain("Added the receipt total");
		expect(second.result).toBe(
			"Order S-1015: added 2 items, order date, shipping, tax and receipt total"
		);
		const order = await onlyOrder();
		expect(order.status).toBe("Shipped");
		expect(order.items).toHaveLength(2);
		expect(order.parcels).toHaveLength(1);
	});

	it("never takes items or money from a shipping email", async () => {
		await apply([shipping({ items: [NEO], totalCents: 18000 })]);
		expect(await onlyOrder()).toMatchObject({ items: [], totalCents: null });
	});

	it("adds tracking numbers once and keeps every parcel", async () => {
		await apply([confirmation()]);
		const one = await apply([shipping()]);
		expect(one.did).toEqual(["Added the UPS tracking number"]);
		expect(one.result).toBe("Order S-1015: added UPS tracking number");
		await apply([
			shipping({ parcels: [{ ...UPS, trackingNumber: "1z999aa1 0123456784" }, FEDEX] })
		]);
		expect((await onlyOrder()).parcels.map((p) => p.carrier).sort()).toEqual(["FedEx", "UPS"]);

		const two = await apply([shipping({ orderNumber: "S-2", parcels: [UPS, FEDEX, FEDEX] })]);
		expect(two.did).toEqual(["Created the order", "Added 2 tracking numbers"]);
	});

	it("raises the status but never lowers it", async () => {
		await apply([confirmation()]);
		const { did } = await apply([shipping({ delivered: true, parcels: [] })]);
		expect(did).toEqual(["Marked the order delivered"]);
		await apply([confirmation()]);
		await apply([shipping()]);
		expect((await onlyOrder()).status).toBe("Delivered");
	});

	it("fills blanks only", async () => {
		await apply([
			confirmation({
				items: [
					{ ...NEO, unitCents: null },
					{ ...FLEX, sku: "" }
				],
				taxCents: null,
				totalCents: null
			})
		]);
		const { did } = await apply([
			confirmation({
				orderDate: "2020-01-01",
				items: [NEO, { ...FLEX, qty: 9 }],
				shippingCents: 700,
				taxCents: 100
			})
		]);
		expect(did).toEqual([
			"Added the tax",
			"Added the receipt total",
			"Added missing prices",
			"Added missing part numbers"
		]);
		const order = await onlyOrder();
		expect(order).toMatchObject({
			orderDate: "2026-12-11",
			shippingCents: 0,
			taxCents: 100,
			totalCents: 36000
		});
		expect(order.items.map((i) => [i.sku, i.qty, i.unitCents])).toEqual([
			["REV-S652", 2, 9000],
			["REV-S159", 2, 9000]
		]);
	});

	it("finds an order by its tracking number alone", async () => {
		await apply([confirmation({ parcels: [UPS] })]);
		await apply([shipping({ orderNumber: "", vendor: "UPS", delivered: true })]);
		const order = await onlyOrder();
		expect(order.status).toBe("Delivered");
		expect(await db.select().from(table.orderVendors)).toHaveLength(1);
	});

	it("creates two orders from one email, even in one shared parcel", async () => {
		const { result, orderIds } = await apply([
			shipping({ orderNumber: "S-1" }),
			shipping({ orderNumber: "S-2" })
		]);
		expect(result).toBe("2 orders: S-1, S-2");
		expect(orderIds).toHaveLength(2);
		expect((await allOrders()).map((o) => o.parcels.length)).toEqual([1, 1]);
	});

	it("saves more items than one D1 statement can hold", async () => {
		const items = Array.from({ length: 40 }, (_, n) => item(`Part ${n}`, `P-${n}`, 1, 100));
		await apply([confirmation({ items, totalCents: 4000 })]);
		expect((await onlyOrder()).items.map((i) => i.name)).toEqual(items.map((i) => i.name));
	});

	it("merges when another email creates the order at the same moment", async () => {
		const email = await addEmail();
		const other = await addEmail();
		let raced = false;
		const racing = new Proxy(db, {
			get(target, prop) {
				const value = Reflect.get(target, prop);
				if (prop !== "batch" && typeof value !== "function") return value;
				if (prop !== "insert") return value?.bind?.(target);
				return (into: unknown) => {
					if (into !== table.orders || raced) return target.insert(into as typeof table.orders);
					raced = true;
					return {
						values: async (row: typeof table.orders.$inferInsert) => {
							await applyReadings(target, other, [shipping()], "fill");
							await target.insert(table.orders).values(row);
						}
					};
				};
			}
		});
		const done = await applyReadings(racing, email, [confirmation()], "fill");
		expect(raced).toBe(true);
		expect(done.did).toContain("Added 2 items");
		const order = await onlyOrder();
		expect(order.parcels).toHaveLength(1);
		expect(order.items).toHaveLength(2);
		expect(await links()).toHaveLength(2);
	});

	it("leaves the order alone when a later reading says it is not an order", async () => {
		const { email } = await apply([confirmation()]);
		const { result } = await apply([{ ...blank, type: "none" }], "fill", email);
		expect(result).toBe("Nothing saved");
		expect(await links()).toHaveLength(1);
	});

	it("leaves the vendor's sources blank for a public mailbox", async () => {
		await apply([confirmation()], "fill", await addEmail([], "Mentor <mentor@gmail.com>"));
		expect((await onlyOrder()).vendor.emailSources).toBe("");
	});
});

describe("replacing", () => {
	it("overwrites with what the admin saved, and a later wrong email is a doubt", async () => {
		const { email } = await apply([confirmation()]);
		const fixed = confirmation({
			orderDate: null,
			items: [NEO, { ...FLEX, qty: 1 }],
			totalCents: 27000
		});
		const { did, result } = await apply([fixed], "replace", email);
		expect(did).toEqual(["Updated the order"]);
		expect(result).toBe("Order S-1015: updated from this email");
		const order = await onlyOrder();
		expect(order).toMatchObject({ orderDate: "2026-12-11", totalCents: 27000 });
		expect(order.items.map((i) => i.qty)).toEqual([2, 1]);
		expect((await links())[0].did).toBe("Created the order with 2 items, updated the order");

		expect(await findDoubt(db, [confirmation()])).toMatchObject({
			result: "Order S-1015: quantity and total changed"
		});
		await apply([confirmation()]);
		expect(await onlyOrder()).toMatchObject({ totalCents: 27000, items: [{ qty: 2 }, { qty: 1 }] });
	});

	it("says nothing new when the admin changed nothing", async () => {
		const { email } = await apply([confirmation()]);
		const before = await onlyOrder();
		expect((await apply([confirmation()], "replace", email)).did).toEqual(["Nothing new"]);
		expect(await onlyOrder()).toEqual(before);
	});

	it("clears items but no other blanks, counts a null quantity as 1, skips empty rows", async () => {
		const { email } = await apply([confirmation()]);
		await apply([blank], "replace", email);
		expect(await onlyOrder()).toMatchObject({ items: [], totalCents: 36000 });
		await apply(
			[{ ...blank, items: [{ ...NEO, qty: null }, item("", "", null, null)] }],
			"replace",
			email
		);
		expect((await onlyOrder()).items.map((i) => i.qty)).toEqual([1]);
	});

	it("saves an order without a number once", async () => {
		const email = await addEmail();
		const receipt = confirmation({ vendor: "Hardware store", orderNumber: "" });
		const first = await apply([receipt], "replace", email);
		expect(first.result).toBe("New Hardware store order: 2 items, $360.00");
		const second = await apply([receipt], "replace", email);
		expect(second.orderIds).toEqual(first.orderIds);
		expect(second.result).toBe("Hardware store order: nothing new");
		expect((await onlyOrder()).orderKey).toBeNull();

		const named = await apply([{ ...receipt, orderNumber: "77" }], "replace", email);
		expect(named.did).toEqual(["Added the order number"]);
		expect((await onlyOrder()).orderKey).toBe("hardwarestore/77");
	});

	it("keeps two orders without numbers apart when saved again", async () => {
		const email = await addEmail();
		const a = confirmation({ orderNumber: "", items: [NEO], totalCents: 18000 });
		const b = confirmation({ orderNumber: "", items: [FLEX], totalCents: 18000 });
		const first = await apply([a, b], "replace", email);
		expect(first.orderIds).toHaveLength(2);
		const second = await apply([b, a], "replace", email);
		expect([...second.orderIds].reverse()).toEqual(first.orderIds);
		expect(await allOrders()).toHaveLength(2);
	});

	it("saves an order whose vendor is still blank", async () => {
		await apply([confirmation({ vendor: "" })], "replace");
		expect(await onlyOrder()).toMatchObject({
			vendor: { name: "Unknown vendor", emailSources: "" },
			orderKey: "unknownvendor/s1015"
		});
	});

	it("renames the order, and keeps its key in step with number and vendor", async () => {
		const { email, orderIds } = await apply([confirmation()]);
		const renamed = await apply([confirmation({ orderNumber: "S-2000" })], "replace", email);
		expect(renamed.orderIds).toEqual(orderIds);
		expect(renamed.did).toEqual(["Changed the order number to S-2000"]);
		expect(await onlyOrder()).toMatchObject({
			orderNumber: "S-2000",
			orderKey: "revrobotics/s2000"
		});
		await apply([confirmation({ orderNumber: "S-2000", vendor: "AndyMark" })], "replace", email);
		expect(await onlyOrder()).toMatchObject({
			vendor: { name: "AndyMark" },
			orderKey: "andymark/s2000"
		});
	});

	it("merges into the order that already has the number", async () => {
		const { orderIds } = await apply([confirmation()]);
		const { email } = await apply([shipping({ orderNumber: "S-1O15" })]);
		const wrong = (await allOrders()).find((o) => o.orderNumber === "S-1O15")!;
		await db
			.update(table.orderParcels)
			.set({ easypostId: "trk_1" })
			.where(eq(table.orderParcels.orderId, wrong.id));
		await db
			.update(table.orders)
			.set({ status: "Delivered", arrivedBy: "Maya" })
			.where(eq(table.orders.id, wrong.id));

		const moved = await apply([shipping()], "replace", email);
		expect(moved.orderIds).toEqual(orderIds);
		const order = await onlyOrder();
		expect(order).toMatchObject({ status: "Delivered", arrivedBy: "Maya" });
		expect(order.items).toHaveLength(2);
		expect(order.parcels).toMatchObject([{ easypostId: "trk_1" }]);
		expect((await links()).map((l) => l.orderId)).toEqual([order.id, order.id]);
	});

	it("merges the same way when only the vendor changed", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping({ vendor: "REV" })]);
		expect(await allOrders()).toHaveLength(2);
		await apply([shipping()], "replace", email);
		expect((await onlyOrder()).parcels).toHaveLength(1);
	});

	it("keeps the old order when another email is linked, without this email's parcel", async () => {
		await apply([confirmation()]);
		await apply([confirmation({ orderNumber: "S-2" })]);
		const { email } = await apply([shipping()]);
		await apply([shipping({ orderNumber: "S-2" })], "replace", email);
		const found = await allOrders();
		expect(found.map((o) => [o.orderNumber, o.parcels.length])).toEqual([
			["S-1015", 0],
			["S-2", 1]
		]);
	});

	it("replaces a tracking number the admin corrected, but not another email's", async () => {
		await apply([shipping({ parcels: [FEDEX] })]);
		const { email } = await apply([shipping({ parcels: [{ ...UPS, trackingNumber: "1ZBAD" }] })]);
		await apply([shipping()], "replace", email);
		expect((await onlyOrder()).parcels.map((p) => p.trackingNumber).sort()).toEqual(
			[FEDEX.trackingNumber, UPS.trackingNumber].sort()
		);
		await apply([shipping({ parcels: [] })], "replace", email);
		expect((await onlyOrder()).parcels).toHaveLength(2);
	});

	it("removes the order of an email that is not about one, unless another email needs it", async () => {
		const { email } = await apply([confirmation()]);
		const second = await apply([shipping()]);
		const none = [{ ...blank, type: "none" as const }];
		expect(await apply(none, "replace", second.email)).toMatchObject({
			did: [],
			result: "Nothing saved",
			orderIds: []
		});
		expect((await onlyOrder()).items).toHaveLength(2);
		await apply(none, "replace", email);
		expect(await allOrders()).toEqual([]);
		expect(await db.select().from(table.orderItems)).toEqual([]);
	});

	it("drops an order the admin removed from the email", async () => {
		const { email } = await apply([
			confirmation({ orderNumber: "S-1" }),
			confirmation({ orderNumber: "S-2" })
		]);
		await apply([confirmation({ orderNumber: "S-2" })], "replace", email);
		expect((await onlyOrder()).orderNumber).toBe("S-2");
	});

	it("keeps the items of both parts when one order was entered in two", async () => {
		const halves = [
			confirmation({ items: [NEO], parcels: [UPS] }),
			confirmation({ items: [FLEX], parcels: [FEDEX] })
		];
		const { email, orderIds } = await apply(halves, "replace");
		expect(orderIds).toHaveLength(1);
		await apply(halves, "replace", email);
		const order = await onlyOrder();
		expect(order.items.map((i) => i.name)).toEqual([NEO.name, FLEX.name]);
		expect(order.parcels).toHaveLength(2);
	});
});

describe("keepOrder", () => {
	const wrong = confirmation({ items: [NEO, { ...FLEX, qty: 1 }], totalCents: 27000 });

	it("links the email without changing the order", async () => {
		await apply([confirmation()]);
		const before = await onlyOrder();
		const email = await addEmail([wrong]);
		expect(await keepOrder(db, email.id, [wrong])).toEqual({
			did: ["Kept the order as it was"],
			result: "Order S-1015: kept as it was",
			orderIds: [before.id]
		});
		expect(await onlyOrder()).toEqual(before);
		expect((await links()).find((l) => l.emailId === email.id)).toMatchObject({
			did: "Kept the order as it was",
			applied: false
		});

		await apply([wrong], "replace", email);
		expect((await onlyOrder()).totalCents).toBe(27000);
		expect((await links()).find((l) => l.emailId === email.id)).toMatchObject({
			did: "Updated the order",
			applied: true
		});
	});

	it("does not rename the kept order when the email turns out to be about another", async () => {
		await apply([confirmation()]);
		const email = await addEmail([wrong]);
		await keepOrder(db, email.id, [wrong]);
		await apply([{ ...wrong, orderNumber: "S-1019" }], "replace", email);
		expect((await allOrders()).map((o) => [o.orderNumber, o.totalCents])).toEqual([
			["S-1015", 36000],
			["S-1019", 27000]
		]);
		expect(await links()).toHaveLength(2);
	});
});

describe("findDoubt", () => {
	const doubt = (...readings: Reading[]) => findDoubt(db, readings);

	it("has none for a clear email, a missing receipt total or a non-order", async () => {
		expect(await doubt(confirmation())).toBeNull();
		expect(await doubt(confirmation({ totalCents: null }))).toBeNull();
		expect(await doubt({ ...blank, type: "none", vendor: "", orderNumber: "" })).toBeNull();
		expect(await doubt(shipping())).toBeNull();
	});

	it("checks the total first", async () => {
		expect(await doubt(confirmation({ vendor: "", totalCents: 39200 }))).toEqual({
			status: "Needs review",
			reason:
				"The items, shipping and tax don’t add up to the receipt total. Check the quantities against the PDF.",
			result: "Total is off by $32.00"
		});
	});

	it("needs a vendor", async () => {
		expect(await doubt(confirmation({ vendor: " ", orderNumber: "" }))).toEqual({
			status: "Needs review",
			reason: "The app couldn’t tell which vendor this is from.",
			result: "No vendor found"
		});
	});

	it("needs an order number", async () => {
		expect(await doubt(confirmation({ orderNumber: "#", items: [], totalCents: null }))).toEqual({
			status: "Needs review",
			reason: "This email has no order number. Check it, then save it as its own order.",
			result: "No order number found"
		});
	});

	it("needs to know the order of a shipping update", async () => {
		const update = shipping({ orderNumber: "" });
		expect(await doubt(update)).toEqual({
			status: "Needs review",
			reason: "This shipping update doesn’t say which order it is for. Enter the order number.",
			result: "No matching order"
		});
		await apply([shipping()]);
		expect(await doubt(update)).toBeNull();
	});

	it("needs items", async () => {
		expect(await doubt(confirmation({ items: [] }))).toEqual({
			status: "Needs review",
			reason: "The app found no items in this order. Enter them by hand.",
			result: "No items found"
		});
	});

	it("holds a missing quantity or a marked item", async () => {
		const unclear = {
			status: "Needs review",
			reason: "Some details weren’t clear. Check the marked items.",
			result: "Some details weren’t clear"
		};
		const noQty = confirmation({ items: [{ ...NEO, qty: null }], totalCents: null });
		expect(await doubt(noQty)).toEqual(unclear);
		expect(await doubt(confirmation({ items: [NEO, { ...FLEX, flag: "Blurry" }] }))).toEqual(
			unclear
		);
	});

	it("holds an email that disagrees, and changes nothing", async () => {
		await apply([confirmation()]);
		const before = await onlyOrder();
		const wrong = confirmation({ items: [NEO, { ...FLEX, qty: 1 }], totalCents: 27000 });
		expect(await doubt(wrong)).toEqual({
			status: "Needs review",
			reason:
				"This email disagrees with what we already have for order S-1015. The order stays as it is until you choose.",
			result: "Order S-1015: quantity and total changed"
		});
		expect(await onlyOrder()).toEqual(before);
		expect(
			(await doubt(confirmation({ orderDate: "2026-12-12", items: [NEO], shippingCents: 18000 })))
				?.result
		).toBe("Order S-1015: order date, items and shipping changed");
	});

	it("returns the first doubt of several readings", async () => {
		expect(
			(await doubt(confirmation(), confirmation({ orderNumber: "" }), confirmation({ items: [] })))
				?.result
		).toBe("No order number found");
	});

	it("holds an email that disagrees with itself about one order", async () => {
		expect(
			(await doubt(confirmation(), confirmation({ items: [NEO], totalCents: 18000 })))?.result
		).toBe("Order S-1015: items and total changed");
	});
});
