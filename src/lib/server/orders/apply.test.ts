import { beforeEach, describe, expect, it } from "vitest";
import { eq, ne } from "drizzle-orm";
import * as table from "$lib/server/db/schema";
import type { DbInstance } from "$lib/server/db";
import type { Reading, ReadingItem } from "$lib/orders/types";
import { applyReadings, findDoubt, keepOrders } from "./apply";
import { findOrder, loadOrder } from "./store";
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
/** D1's all-or-nothing `batch` on the test database; `before` runs just ahead of the first one. */
const withBatch = (before?: () => Promise<unknown>): DbInstance => {
	const { $client } = db as unknown as { $client: { exec: (sql: string) => void } };
	let interrupt = before;
	const batch = async (statements: PromiseLike<unknown>[]) => {
		const first = interrupt;
		interrupt = undefined;
		await first?.();
		$client.exec("BEGIN");
		try {
			for (const statement of statements) await statement;
			$client.exec("COMMIT");
		} catch (error) {
			$client.exec("ROLLBACK");
			throw error;
		}
	};
	return new Proxy(db, {
		get(target, prop) {
			if (prop === "batch") return batch;
			const value = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		}
	});
};
const orderNumbered = async (number: string) =>
	(await allOrders()).find((o) => o.orderNumber === number)!;
const keepOrder = async (_: DbInstance, emailId: string, [reading]: Reading[]) =>
	keepOrders(db, emailId, [(await findOrder(db, reading, "2026-12-19"))!]);
const vendors = () => db.select().from(table.orderVendors);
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
		expect(await findDoubt(db, [receipt], "2026-12-19")).toBeNull();
		const second = await apply([receipt]);
		expect(second.did).toEqual(["Nothing new"]);
		expect(second.result).toBe("Order S-1015: nothing new");
		expect(second.orderIds).toEqual(first.orderIds);
		expect(await onlyOrder()).toEqual({ ...before, version: before.version + 1 });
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
		await apply([shipping({ parcels: [] })]);
		expect((await onlyOrder()).status).toBe("Delivered");
	});

	it("reopens a Delivered order for a new parcel, unless a person marked it arrived", async () => {
		await apply([confirmation({ parcels: [UPS] })]);
		await apply([shipping({ delivered: true })]);
		// The same parcel again is old news.
		await apply([shipping()]);
		expect((await onlyOrder()).status).toBe("Delivered");
		await apply([shipping({ delivered: true, parcels: [{ ...UPS, trackingNumber: "1Z2" }] })]);
		expect((await onlyOrder()).status).toBe("Delivered");
		const recent = await addEmail();
		await db.update(table.orderEmails).set({ receivedAt: new Date() });
		const { did } = await apply([shipping({ parcels: [FEDEX] })], "fill", recent);
		expect(did).toEqual(["Added the FedEx tracking number"]);
		expect((await onlyOrder()).status).toBe("Shipped");

		await db.update(table.orders).set({ status: "Delivered", arrivedBy: "Maya" });
		await apply([shipping({ parcels: [{ carrier: "USPS", trackingNumber: "9400" }] })]);
		expect(await onlyOrder()).toMatchObject({ status: "Delivered", arrivedBy: "Maya" });
	});

	it("doesn't reopen a Delivered order for an email from before the tracking window", async () => {
		const from = async (days: number) => {
			const { id, fromAddress } = await addEmail();
			const receivedAt = new Date(Date.now() - days * 864e5);
			await db.update(table.orderEmails).set({ receivedAt }).where(eq(table.orderEmails.id, id));
			return { id, fromAddress };
		};
		await apply([confirmation({ parcels: [UPS] })]);
		await apply([shipping({ delivered: true })]);
		await apply([shipping({ parcels: [FEDEX] })], "fill", await from(50));
		const order = await onlyOrder();
		expect([order.status, order.parcels.length]).toEqual(["Delivered", 2]);
		const usps = { carrier: "USPS", trackingNumber: "9400" };
		await apply([shipping({ parcels: [usps] })], "fill", await from(40));
		expect((await onlyOrder()).status).toBe("Shipped");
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
				orderDate: null,
				shippingCents: null,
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
		const [email, other] = [await addEmail(), await addEmail()];
		const racing = withBatch(() => applyReadings(db, other, [shipping()], "fill"));
		const done = await applyReadings(racing, email, [confirmation()], "fill");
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
		expect(order).toMatchObject({ orderDate: null, totalCents: 27000 });
		expect(order.items.map((i) => i.qty)).toEqual([2, 1]);
		expect((await links())[0].did).toBe("Created the order with 2 items, updated the order");

		expect(await findDoubt(db, [confirmation()], "2026-12-19")).toMatchObject({
			result: "Order S-1015: quantity and total changed"
		});
		expect((await apply([confirmation()])).doubt).toBeDefined();
		expect(await onlyOrder()).toMatchObject({ totalCents: 27000, items: [{ qty: 2 }, { qty: 1 }] });
	});

	it("says nothing new when the admin changed nothing", async () => {
		const { email } = await apply([confirmation()]);
		const before = await onlyOrder();
		expect((await apply([confirmation()], "replace", email)).did).toEqual(["Nothing new"]);
		expect(await onlyOrder()).toEqual(before);
	});

	it("clears what the admin cleared, counts a null quantity as 1, skips empty rows", async () => {
		const { email } = await apply([confirmation()]);
		await apply([blank], "replace", email);
		expect(await onlyOrder()).toMatchObject({ items: [], totalCents: null, shippingCents: null });
		await apply(
			[{ ...blank, items: [{ ...NEO, qty: null }, item("", "", null, null)] }],
			"replace",
			email
		);
		expect((await onlyOrder()).items.map((i) => i.qty)).toEqual([1]);
	});

	it("leaves an amount or date that came from another email", async () => {
		const { email } = await apply([confirmation({ orderDate: null, taxCents: null })]);
		const second = await apply([confirmation({ taxCents: 100, discountCents: 100 })]);
		const bare = { orderDate: null, shippingCents: null, taxCents: null, totalCents: null };
		await apply([confirmation(bare)], "replace", email);
		// The second email says all of these, so clearing them on the first changes nothing.
		const kept = { orderDate: "2026-12-11", shippingCents: 0, taxCents: 100, totalCents: 36000 };
		expect(await onlyOrder()).toMatchObject(kept);
		await apply([confirmation(bare)], "replace", second.email);
		expect(await onlyOrder()).toMatchObject({ ...bare, discountCents: null });
	});

	it("keeps part numbers another email added, unless the admin cleared them", async () => {
		const unnumbered = [NEO, { ...FLEX, sku: "" }];
		const { email } = await apply([confirmation({ items: unnumbered })]);
		await apply([confirmation()]);
		const skus = async () => (await onlyOrder()).items.map((i) => [i.sku, i.qty]);
		const more = unnumbered.map((i) => ({ ...i, qty: 3 }));
		await apply([confirmation({ items: more, totalCents: 54000 })], "replace", email);
		expect(await skus()).toEqual([
			["REV-S652", 3],
			["REV-S159", 3]
		]);
		const cleared = more.map((i) => ({ ...i, sku: "" }));
		await apply([confirmation({ items: cleared, totalCents: 54000 })], "replace", email);
		expect(await skus()).toEqual([
			["", 3],
			["REV-S159", 3]
		]);
	});

	it("writes nothing when an order moved since it was compared", async () => {
		const { email, orderIds } = await apply([confirmation()]);
		const [orderId] = orderIds;
		const fixed = [confirmation({ totalCents: 5 }), confirmation({ orderNumber: "S-2" })];
		const save = (version: number) =>
			applyReadings(db, email, fixed, "replace", { compared: [{ orderId, version }] });
		expect(await save(4)).toMatchObject({
			moved: true,
			conflicts: [{ orderId, version: 0, changes: [{ field: "Receipt total", next: "$0.05" }] }]
		});
		expect(await onlyOrder()).toMatchObject({ totalCents: 36000, version: 0 });
		expect((await save(0)).conflicts).toBeUndefined();
		expect(await allOrders()).toHaveLength(2);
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

	it("takes the parcels only this email named off an order others support", async () => {
		const none = [{ ...blank, type: "none" as const }];
		await apply([confirmation({ parcels: [FEDEX] })]);
		const { email } = await apply([shipping({ parcels: [UPS, FEDEX] })]);
		await apply(none, "replace", email);
		const order = await onlyOrder();
		expect(order.parcels.map((p) => p.carrier)).toEqual(["FedEx"]);
		expect(order).toMatchObject({ status: "Shipped", totalCents: 36000 });
		expect(await links()).toHaveLength(1);
	});

	it("leaves every parcel when an email that was only kept is unlinked", async () => {
		await apply([confirmation()]);
		const { orderIds } = await apply([shipping()]);
		const wrong = confirmation({ totalCents: 1, parcels: [UPS] });
		const email = await addEmail([wrong]);
		await keepOrder(db, email.id, [wrong]);
		// Nobody else names the parcel, as when a person added it.
		await db
			.update(table.orderEmails)
			.set({ readings: [] })
			.where(ne(table.orderEmails.id, email.id));
		await apply([{ ...blank, type: "none" }], "replace", email);
		expect((await loadOrder(db, orderIds[0]))?.parcels).toHaveLength(1);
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

describe("keepOrders", () => {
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
		expect(await onlyOrder()).toEqual({ ...before, version: before.version + 1 });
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
	const doubt = (...readings: Reading[]) => findDoubt(db, readings, "2026-12-19");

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

describe("carriers are not vendors", () => {
	const ONTRAC = { carrier: "OnTrac", trackingNumber: "D100" };

	it("keeps the vendor when an admin adds a parcel to a carrier's email", async () => {
		await apply([confirmation({ parcels: [UPS] })]);
		const notice = shipping({ vendor: "UPS", orderNumber: "" });
		expect(await findDoubt(db, [notice], "2026-12-19")).toBeNull();
		const { email } = await apply([notice]);
		await apply([{ ...notice, parcels: [UPS, ONTRAC] }], "replace", email);
		const order = await onlyOrder();
		expect(order).toMatchObject({
			vendor: { name: "REV Robotics" },
			orderKey: "revrobotics/s1015"
		});
		expect(order.parcels).toHaveLength(2);
		await apply([{ ...notice, vendor: "FedEx" }], "replace", email);
		expect((await onlyOrder()).vendor.name).toBe("REV Robotics");
		expect(await vendors()).toHaveLength(1);
	});

	it("changes the vendor of an order found by tracking only when the admin changed the field", async () => {
		const email = await addEmail();
		await apply([confirmation({ vendor: "REV", orderNumber: "", parcels: [UPS] })], "fill", email);
		const notice = shipping({ vendor: "Shipper Co", orderNumber: "" });
		// The only applied email is the second one, so a changed vendor is a rename.
		await db.delete(table.orderEmailLinks);
		const { email: second } = await apply([notice]);
		await apply([notice], "replace", second);
		expect((await onlyOrder()).vendor.name).toBe("REV");
		await apply([{ ...notice, vendor: "AndyMark" }], "replace", second);
		expect((await onlyOrder()).vendor.name).toBe("AndyMark");
	});

	it("finds a carrier's order by number when exactly one order has it", async () => {
		await apply([confirmation()]);
		const notice = shipping({ vendor: "FedEx", parcels: [FEDEX] });
		expect(await findDoubt(db, [notice], "2026-12-19")).toBeNull();
		expect(await findDoubt(db, [{ ...notice, vendor: "" }], "2026-12-19")).toBeNull();
		expect((await apply([notice])).result).toBe("Order S-1015: added FedEx tracking number");
		await apply([shipping({ vendor: "", parcels: [UPS] })], "replace");
		expect((await onlyOrder()).parcels).toHaveLength(2);
	});

	it("holds a carrier's email when no order, or more than one, has the number", async () => {
		const notice = shipping({ vendor: "UPS" });
		const held = { result: "No matching order" };
		expect(await findDoubt(db, [notice], "2026-12-19")).toMatchObject(held);
		expect(await apply([notice])).toMatchObject({ did: [], orderIds: [], doubt: held });
		expect(await allOrders()).toEqual([]);
		for (const vendor of [
			"United Parcel Service",
			"United States Postal Service",
			"U.S. Postal Service",
			"Federal Express",
			"DHL Express",
			"Amazon Logistics",
			"LaserShip",
			"OnTrac"
		]) {
			expect(await findDoubt(db, [{ ...notice, vendor }], "2026-12-19")).toMatchObject(held);
		}
		await apply([confirmation()]);
		await apply([confirmation({ vendor: "AndyMark" })]);
		expect(await findDoubt(db, [notice], "2026-12-19")).toMatchObject(held);
	});

	it("never makes a carrier the vendor of a new order", async () => {
		expect(await findDoubt(db, [confirmation({ vendor: "UPS" })], "2026-12-19")).toMatchObject({
			result: "No vendor found"
		});
		await apply([shipping({ vendor: "UPS" })], "replace");
		expect((await onlyOrder()).vendor.name).toBe("Unknown vendor");
	});

	it("keeps two shops with the same order number apart", async () => {
		await apply([confirmation({ orderNumber: "1001" })]);
		await apply([shipping({ vendor: "AndyMark", orderNumber: "1001" })]);
		expect(await allOrders()).toHaveLength(2);
	});
});

describe("delivered parcels", () => {
	const delivered = (patch: Partial<Reading> = {}) => shipping({ delivered: true, ...patch });
	const statuses = async () => {
		const order = await onlyOrder();
		return [order.status, ...order.parcels.map((p) => p.status).sort()];
	};

	it("waits for every parcel", async () => {
		await apply([confirmation({ parcels: [UPS, FEDEX] })]);
		const first = await apply([delivered()]);
		expect(first.did).toEqual(["Marked the UPS parcel delivered"]);
		expect(first.result).toBe("Order S-1015: marked UPS parcel delivered");
		expect(await statuses()).toEqual(["Shipped", "delivered", "unknown"]);
		expect((await apply([delivered({ parcels: [FEDEX] })])).did).toEqual([
			"Marked the order delivered"
		]);
		expect(await statuses()).toEqual(["Delivered", "delivered", "delivered"]);
	});

	it("means the only parcel when it names none, and nothing when there are two", async () => {
		await apply([confirmation({ parcels: [UPS] })]);
		await apply([delivered({ parcels: [] })]);
		expect(await statuses()).toEqual(["Delivered", "delivered"]);

		await apply([confirmation({ orderNumber: "S-2", parcels: [UPS, FEDEX] })]);
		expect((await apply([delivered({ orderNumber: "S-2", parcels: [] })])).did).toEqual([
			"Nothing new"
		]);
		expect((await orderNumbered("S-2")).status).toBe("Shipped");
	});

	it("follows the parcels after any write", async () => {
		await apply([shipping({ parcels: [UPS] })]);
		await db.update(table.orderParcels).set({ status: "delivered" });
		const { did } = await apply([confirmation()]);
		expect(did).toContain("Marked the order delivered");
		expect((await statuses())[0]).toBe("Delivered");
	});

	it("creates a delivered order with a delivered parcel", async () => {
		await apply([delivered()]);
		expect(await statuses()).toEqual(["Delivered", "delivered"]);
	});

	it("does not call a merged order delivered while one of its parcels is on the way", async () => {
		await apply([confirmation({ parcels: [FEDEX] })]);
		const { email } = await apply([delivered({ orderNumber: "S-9" })]);
		await apply([delivered()], "replace", email);
		expect(await statuses()).toEqual(["Shipped", "delivered", "unknown"]);
	});
});

describe("an order the admin has not seen", () => {
	const typed = confirmation({ items: [{ ...NEO, qty: 5 }], totalCents: 45000 });

	it("returns the conflicts and writes nothing until confirmed", async () => {
		const { orderIds } = await apply([confirmation()]);
		const email = await addEmail([{ ...typed, orderNumber: "S-101S" }]);
		const before = [await allOrders(), await links(), await vendors()];
		const fresh = confirmation({ orderNumber: "S-7", vendor: "AndyMark" });
		const done = await applyReadings(db, email, [fresh, typed], "replace");
		expect(done).toMatchObject({ did: [], orderIds: [] });
		expect(done.conflicts).toEqual([
			{
				orderId: orderIds[0],
				orderNumber: "S-1015",
				version: 0,
				changes: [
					{ field: `Quantity of ${NEO.name}`, now: "2", next: "5" },
					{ field: FLEX.name, now: "2", next: "Not in this email" },
					{ field: "Receipt total", now: "$360.00", next: "$450.00" }
				]
			}
		]);
		expect([await allOrders(), await links(), await vendors()]).toEqual(before);

		const sure = await applyReadings(db, email, [typed], "replace", {
			confirmed: done.conflicts
		});
		expect(sure.conflicts).toBeUndefined();
		expect((await onlyOrder()).totalCents).toBe(45000);
	});

	it("asks again when the order changed after the admin confirmed", async () => {
		await apply([confirmation()]);
		const email = await addEmail();
		const asked = await applyReadings(db, email, [typed], "replace");
		await apply([shipping()]);
		const before = await onlyOrder();
		const again = await applyReadings(db, email, [typed], "replace", {
			confirmed: asked.conflicts
		});
		expect(again.conflicts).toMatchObject([{ orderId: before.id, version: before.version }]);
		expect(await onlyOrder()).toEqual(before);
		await applyReadings(db, email, [typed], "replace", { confirmed: again.conflicts });
		expect((await onlyOrder()).totalCents).toBe(45000);
	});

	it("keeps what a confirmed reading leaves blank", async () => {
		await apply([confirmation()]);
		const save = async (reading: Reading) => {
			const email = await addEmail();
			const { conflicts } = await applyReadings(db, email, [reading], "replace");
			expect(conflicts).toHaveLength(1);
			await applyReadings(db, email, [reading], "replace", { confirmed: conflicts });
		};
		await save(confirmation({ items: [], shippingCents: null, taxCents: null, totalCents: 36500 }));
		expect(await onlyOrder()).toMatchObject({
			items: [{ name: NEO.name }, { name: FLEX.name }],
			shippingCents: 0,
			taxCents: 0,
			totalCents: 36500
		});
		await save(
			confirmation({
				items: [
					{ ...NEO, qty: 3, unitCents: null },
					{ ...FLEX, sku: "", qty: null }
				],
				totalCents: null
			})
		);
		const order = await onlyOrder();
		expect(order.totalCents).toBe(36500);
		expect(order.items.map((i) => [i.sku, i.qty, i.unitCents])).toEqual([
			["REV-S652", 3, 9000],
			["REV-S159", 2, 9000]
		]);
	});

	it("fills as usual when nothing differs", async () => {
		await apply([confirmation({ totalCents: null })]);
		const same = confirmation({ items: [{ ...NEO, name: "neo vortex motor" }, FLEX] });
		const { did } = await apply([same], "replace", await addEmail([{ ...same, vendor: "REW" }]));
		expect(did).toEqual(["Added the receipt total"]);
		expect((await onlyOrder()).items[0].name).toBe(NEO.name);
	});

	it("asks nothing when the stored reading already led to the order", async () => {
		await apply([confirmation()]);
		const done = await apply([typed], "replace", await addEmail([typed]));
		expect(done.conflicts).toBeUndefined();
		expect((await onlyOrder()).totalCents).toBe(45000);
	});
});

describe("correcting an order other emails share", () => {
	it("moves only this email and its own parcels to a new order", async () => {
		const first = await apply([confirmation({ parcels: [FEDEX] })]);
		const { email } = await apply([shipping({ parcels: [UPS, FEDEX] })]);
		const moved = await apply(
			[shipping({ orderNumber: "S-3", parcels: [UPS, FEDEX] })],
			"replace",
			email
		);
		expect(moved.result).toMatch(/^New order S-3/);
		const old = await orderNumbered("S-1015");
		expect(old).toMatchObject({ id: first.orderIds[0], totalCents: 36000 });
		expect(old.parcels.map((p) => p.carrier)).toEqual(["FedEx"]);
		expect((await orderNumbered("S-3")).parcels).toHaveLength(2);
		expect((await links()).map((l) => l.orderId).sort()).toEqual(
			[old.id, moved.orderIds[0]].sort()
		);
	});

	it("does the same for a corrected vendor", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping()]);
		await apply([shipping({ vendor: "AndyMark" })], "replace", email);
		expect((await allOrders()).map((o) => [o.vendor.name, o.parcels.length]).sort()).toEqual([
			["AndyMark", 1],
			["REV Robotics", 0]
		]);
	});

	it("takes a mistyped tracking number off the old order", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping({ parcels: [{ ...UPS, trackingNumber: "1ZBAD" }] })]);
		await apply([shipping({ orderNumber: "S-3" })], "replace", email);
		expect((await orderNumbered("S-1015")).parcels).toEqual([]);
		expect((await orderNumbered("S-3")).parcels.map((p) => p.trackingNumber)).toEqual([
			UPS.trackingNumber
		]);
	});

	it("still renames when the only other email was kept, not applied", async () => {
		const { email, orderIds } = await apply([confirmation()]);
		const wrong = confirmation({ totalCents: 1 });
		await keepOrder(db, (await addEmail([wrong])).id, [wrong]);
		const renamed = await apply([confirmation({ orderNumber: "S-3" })], "replace", email);
		expect(renamed.orderIds).toEqual(orderIds);
		expect((await onlyOrder()).orderNumber).toBe("S-3");
	});

	it("does not give a corrected vendor the sender another vendor already has", async () => {
		const { email } = await apply([confirmation({ vendor: "REV Robotcs" })]);
		await apply([confirmation()], "replace", email);
		expect((await onlyOrder()).vendor).toMatchObject({ name: "REV Robotics", emailSources: "" });
	});
});

describe("what an order keeps when an email leaves it", () => {
	const none = [{ ...blank, type: "none" as const }];

	it("is removed with its last used email, though another one was kept on it", async () => {
		const { email } = await apply([confirmation()]);
		const wrong = confirmation({ totalCents: 1 });
		const keeper = await addEmail([wrong]);
		await keepOrder(db, keeper.id, [wrong]);
		await apply(none, "replace", email);
		expect(await allOrders()).toEqual([]);
		expect(await links()).toEqual([]);
	});

	it("takes the kept email along when its last used email moves", async () => {
		await apply([confirmation({ orderNumber: "S-3" })]);
		const { email } = await apply([confirmation({ parcels: [UPS] })]);
		const wrong = confirmation({ totalCents: 1 });
		const keeper = await addEmail([wrong]);
		await keepOrder(db, keeper.id, [wrong]);
		const moved = confirmation({ orderNumber: "S-3", parcels: [UPS] });
		await applyReadings(withBatch(), email, [moved], "replace");
		const order = await onlyOrder();
		expect(order).toMatchObject({ orderNumber: "S-3", parcels: [{ carrier: "UPS" }] });
		expect((await links()).find((l) => l.emailId === keeper.id)).toMatchObject({
			orderId: order.id,
			did: "Kept the order as it was",
			applied: false
		});
	});

	it("goes back to Placed without the shipping email", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping({ delivered: true, parcels: [] })]);
		expect((await onlyOrder()).status).toBe("Delivered");
		await apply(none, "replace", email);
		expect(await onlyOrder()).toMatchObject({ status: "Placed", totalCents: 36000 });
	});

	it("goes back the same way when the email moves", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping()]);
		await apply([shipping({ orderNumber: "S-3" })], "replace", email);
		expect((await orderNumbered("S-1015")).status).toBe("Placed");
		expect((await orderNumbered("S-3")).status).toBe("Shipped");
	});

	it("stays Shipped or Delivered when another email still says so", async () => {
		await apply([confirmation()]);
		await apply([shipping({ parcels: [] })]);
		const { email } = await apply([shipping({ delivered: true, parcels: [] })]);
		await apply(none, "replace", email);
		expect((await onlyOrder()).status).toBe("Shipped");

		await apply([shipping({ delivered: true, parcels: [] })]);
		const second = await apply([shipping()]);
		await apply(none, "replace", second.email);
		expect((await onlyOrder()).status).toBe("Delivered");
	});

	it("becomes Delivered when the parcel still on its way leaves with the email", async () => {
		await apply([confirmation({ parcels: [FEDEX] })]);
		const { email } = await apply([shipping()]);
		await apply([shipping({ delivered: true, parcels: [FEDEX] })]);
		expect((await onlyOrder()).status).toBe("Shipped");
		await apply(none, "replace", email);
		expect((await onlyOrder()).status).toBe("Delivered");
	});

	it("never takes back an arrival a person marked", async () => {
		await apply([confirmation()]);
		const { email } = await apply([shipping()]);
		await db.update(table.orders).set({ status: "Delivered", arrivedBy: "Maya" });
		await apply(none, "replace", email);
		expect(await onlyOrder()).toMatchObject({ status: "Delivered", arrivedBy: "Maya" });
	});

	it("clears items and money that only the leaving email gave", async () => {
		await apply([shipping()]);
		const { email } = await apply([confirmation()]);
		await apply([confirmation({ orderNumber: "S-3" })], "replace", email);
		expect(await orderNumbered("S-1015")).toMatchObject({
			items: [],
			shippingCents: null,
			taxCents: null,
			totalCents: null,
			status: "Shipped"
		});
		expect((await orderNumbered("S-3")).items).toHaveLength(2);
	});

	describe("with another order email", () => {
		const good = confirmation({
			orderDate: "2026-12-11",
			items: [NEO, { ...FLEX, unitCents: null }],
			totalCents: 36000
		});
		const receive = (id: string, day: number, status = "Read") =>
			db
				.update(table.orderEmails)
				.set({
					receivedAt: new Date(Date.UTC(2026, 11, day)),
					status,
					reviewedAt: status === "Corrected" ? now : null
				})
				.where(eq(table.orderEmails.id, id));
		const wrong = confirmation({
			orderDate: "2026-11-01",
			items: [{ ...NEO, qty: 9 }],
			shippingCents: 700,
			taxCents: null,
			totalCents: 81700
		});
		const facts = async () => {
			const o = await orderNumbered("S-1015");
			return {
				date: o.orderDate,
				money: [o.shippingCents, o.taxCents, o.discountCents, o.totalCents],
				items: o.items.map((i) => [i.name, i.sku, i.qty, i.unitCents])
			};
		};
		/** Linked to the order, though the order was never changed to what it says. */
		const addUsed = async (reading: Reading, day: number, status?: string) => {
			const email = await addEmail([reading]);
			const { id } = await orderNumbered("S-1015");
			await db.insert(table.orderEmailLinks).values({ emailId: email.id, orderId: id, did: "x" });
			await receive(email.id, day, status);
		};

		it("goes back to the latest one's details, with gaps filled from the others", async () => {
			const { email } = await apply([wrong]);
			await addUsed(confirmation({ taxCents: 5, discountCents: 10, totalCents: 1 }), 2);
			await addUsed({ ...good, taxCents: null }, 3);
			await apply(none, "replace", email);
			expect(await facts()).toEqual({
				date: "2026-12-11",
				money: [0, 5, 10, 36000],
				items: [
					[NEO.name, NEO.sku, 2, 9000],
					[FLEX.name, FLEX.sku, 2, 9000]
				]
			});
		});

		it("prefers the one a person corrected, also when the email moves", async () => {
			const { email } = await apply([wrong]);
			await addUsed(
				confirmation({ items: [{ ...NEO, qty: 3 }], totalCents: 27000 }),
				2,
				"Corrected"
			);
			await addUsed(good, 3);
			await apply([{ ...wrong, orderNumber: "S-3" }], "replace", email);
			expect(await facts()).toMatchObject({
				money: [0, 0, null, 27000],
				items: [[NEO.name, NEO.sku, 3, 9000]]
			});
			expect((await orderNumbered("S-3")).items.map((i) => i.qty)).toEqual([9]);
		});

		it("changes nothing when a shipping email leaves", async () => {
			await apply([good]);
			await db.update(table.orders).set({ totalCents: 123 });
			const { email } = await apply([shipping()]);
			await apply(none, "replace", email);
			expect((await facts()).money[3]).toBe(123);
		});
	});

	it("looks only at the readings about that order", async () => {
		await apply([shipping({ parcels: [] }), confirmation({ orderNumber: "S-2", parcels: [] })]);
		const { email } = await apply([confirmation()]);
		await apply(none, "replace", email);
		expect((await orderNumbered("S-1015")).items).toEqual([]);
		expect((await orderNumbered("S-2")).items).toHaveLength(2);
	});
});

it("does not move an order onto itself", async () => {
	const mine = await apply([confirmation({ vendor: "AndyMark", orderNumber: "S-1" })]);
	const { email } = await apply([
		shipping({ vendor: "UPS", orderNumber: "S-1", parcels: [FEDEX] })
	]);
	await apply([confirmation({ orderNumber: "S-1", parcels: [UPS] })]);
	// The tracking number leads to REV's order, but the corrected vendor leads back to AndyMark's.
	const done = await apply(
		[shipping({ vendor: "AndyMark", orderNumber: "", parcels: [UPS] })],
		"replace",
		email
	);
	expect(done.orderIds).toEqual(mine.orderIds);
	expect(done.did).toEqual(["Added the UPS tracking number", "Updated the order"]);
	const order = await loadOrder(db, mine.orderIds[0]);
	expect(order?.items).toHaveLength(2);
	expect(order?.parcels.map((p) => p.carrier)).toEqual(["UPS"]);
	expect(await allOrders()).toHaveLength(2);
});

it("says that the email moved when its order merges into another", async () => {
	await apply([confirmation()]);
	const { email } = await apply([confirmation({ orderNumber: "S-1O15" })]);
	const { did, result } = await apply([confirmation()], "replace", email);
	expect(did).toEqual(["Moved this email from order S-1O15"]);
	expect(result).toBe("Order S-1015: moved from order S-1O15");
});

describe("two emails at the same moment", () => {
	it("returns a doubt when an email applied just before this one disagrees", async () => {
		const other = confirmation({ items: [NEO, { ...FLEX, qty: 1 }], totalCents: 27000 });
		expect(await findDoubt(db, [other], "2026-12-19")).toBeNull();
		await apply([confirmation()]);
		const before = await onlyOrder();
		const fine = confirmation({ orderNumber: "S-2" });
		const done = await apply([other, fine]);
		expect(done).toMatchObject({
			result: "Order S-1015: quantity and total changed",
			doubt: { status: "Needs review", result: "Order S-1015: quantity and total changed" }
		});
		expect(done.orderIds).toEqual([(await orderNumbered("S-2")).id]);
		expect(await orderNumbered("S-1015")).toEqual(before);
		expect(await links()).toHaveLength(2);
	});

	it("adds the items of an order without items once", async () => {
		await apply([shipping()]);
		const [a, b] = [await addEmail(), await addEmail()];
		const racing = withBatch(() => applyReadings(db, a, [confirmation()], "fill"));
		const done = await applyReadings(racing, b, [confirmation()], "fill");
		expect(done.did).toEqual(["Nothing new"]);
		expect((await onlyOrder()).items).toHaveLength(2);
		expect(await links()).toHaveLength(3);
	});

	it("returns a doubt when the order created first disagrees", async () => {
		const [a, b] = [await addEmail(), await addEmail()];
		const other = confirmation({ items: [NEO, { ...FLEX, qty: 1 }], totalCents: 27000 });
		const racing = withBatch(() => applyReadings(db, a, [confirmation()], "fill"));
		const done = await applyReadings(racing, b, [other], "fill");
		expect(done).toMatchObject({
			did: [],
			orderIds: [],
			result: "Order S-1015: quantity and total changed",
			doubt: { status: "Needs review" }
		});
		expect((await onlyOrder()).totalCents).toBe(36000);
		expect(await links()).toHaveLength(1);
	});

	it("keeps an order that gains an email while its only other email leaves", async () => {
		const { email } = await apply([confirmation()]);
		const late = await addEmail();
		const racing = withBatch(() => applyReadings(db, late, [shipping()], "fill"));
		await applyReadings(racing, email, [confirmation({ orderNumber: "S-3" })], "replace");
		expect((await allOrders()).map((o) => [o.orderNumber, o.parcels.length])).toEqual([
			["S-1015", 1],
			["S-3", 0]
		]);
	});

	it("gives up with the error when the order never holds still", async () => {
		const { email } = await apply([shipping()]);
		const busy = new Proxy(db, {
			get(target, prop) {
				if (prop === "batch") {
					return () =>
						Promise.reject(new Error("D1_ERROR: NOT NULL constraint failed: orders.version"));
				}
				const value = Reflect.get(target, prop);
				return typeof value === "function" ? value.bind(target) : value;
			}
		});
		await expect(applyReadings(busy, email, [confirmation()], "fill")).rejects.toThrow("version");
		expect((await onlyOrder()).items).toEqual([]);
	});
});

it("repoints part requests when a merge deletes their order", async () => {
	const { orderIds } = await apply([confirmation()]);
	const { email, orderIds: wrongIds } = await apply([confirmation({ orderNumber: "S-1O15" })]);
	const [old, kept] = [wrongIds[0], orderIds[0]];
	await db.insert(table.partRequests).values({
		item: "Motor",
		qty: 1,
		requestedByName: "Sam",
		createdAt: now,
		confirmedLine: `${old}:revs652`,
		rejectedLines: [`${old}:revs159`, "other:x"]
	});
	await applyReadings(withBatch(), email, [confirmation()], "replace");
	await onlyOrder();
	expect(await db.select().from(table.partRequests)).toMatchObject([
		{ confirmedLine: `${kept}:revs652`, rejectedLines: [`${kept}:revs159`, "other:x"] }
	]);
});
