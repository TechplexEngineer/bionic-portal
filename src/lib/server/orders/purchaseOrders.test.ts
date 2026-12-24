import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import type { Reading } from "$lib/orders/types";
import { applyReadings, findDoubt } from "./apply";
import { saveReview } from "./review";
import { loadOrder } from "./store";
import { createTestDb } from "./testDb";

// McMaster-Carr's purchase orders are a date and a name, so they come back every year.
const PO = "0408JSMITH";
const from = "sales@mcmaster.com";
const screw = { name: "Screw", sku: "91251A1", qty: 1, unitCents: 1000, flag: "" };
const nut = { name: "Nut", sku: "95462A1", qty: 2, unitCents: 250, flag: "" };
const order = (over: Partial<Reading> = {}): Reading => ({
	type: "order",
	vendor: "McMaster-Carr",
	orderNumber: "1963069",
	poNumber: PO,
	orderDate: "2024-04-08",
	items: [screw],
	shippingCents: null,
	taxCents: null,
	discountCents: null,
	totalCents: 1000,
	parcels: [],
	delivered: false,
	...over
});
const shipping = (over: Partial<Reading> = {}) =>
	order({
		type: "shipping",
		orderNumber: "",
		orderDate: null,
		items: [],
		totalCents: null,
		parcels: [{ carrier: "UPS", trackingNumber: "1Z1" }],
		...over
	});
const receipt = (over: Partial<Reading> = {}) =>
	order({ orderNumber: "", orderDate: null, shippingCents: 0, ...over });
const order2026 = (over: Partial<Reading> = {}) =>
	order({
		orderNumber: "5510610",
		orderDate: "2026-04-08",
		items: [nut],
		totalCents: 500,
		...over
	});

let db: DbInstance;
let n = 0;
beforeEach(() => {
	db = createTestDb();
});

/** One email as the sync handles it: held when there is a doubt, else applied. */
async function receive(day: string, reading: Reading) {
	const at = new Date(`${day}T17:00:00Z`);
	const [email] = await db
		.insert(table.orderEmails)
		.values({
			gmailId: `g${++n}`,
			fromAddress: from,
			subject: "Order",
			receivedAt: at,
			bodyText: "Hi",
			createdAt: at
		})
		.returning();
	const doubt = await findDoubt(db, [reading], day);
	const done = doubt ?? (await applyReadings(db, email, [reading], "fill"));
	await db
		.update(table.orderEmails)
		.set({ readings: [reading], status: doubt ? "Needs review" : "Read" })
		.where(eq(table.orderEmails.id, email.id));
	return { id: email.id, held: doubt !== null, result: done.result, reason: doubt?.reason };
}
const save = (id: string, reading: Reading) =>
	saveReview(db, { emailId: id, version: 1, admin: "Sam", readings: [reading] });
const allOrders = async () => {
	const rows = await db
		.select({ id: table.orders.id })
		.from(table.orders)
		.orderBy(table.orders.orderDate);
	return Promise.all(rows.map(async (r) => (await loadOrder(db, r.id))!));
};

describe("a purchase order used again", () => {
	it("keeps the orders of two years apart, with their shipping updates and receipts", async () => {
		await receive("2024-04-08", order());
		await receive("2026-04-08", order2026());
		expect(await receive("2026-04-09", shipping())).toMatchObject({ held: false });
		const paid = await receive("2026-04-11", receipt({ items: [nut], totalCents: 500 }));
		expect(paid).toMatchObject({ held: false, result: "Order 5510610: added shipping" });
		expect(await allOrders()).toMatchObject([
			{ orderNumber: "1963069", poNumber: PO, status: "Placed", parcels: [], shippingCents: null },
			{ orderNumber: "5510610", poNumber: PO, status: "Shipped", shippingCents: 0 }
		]);
	});

	it("does not give an old order the shipping update of a newer one", async () => {
		await receive("2024-04-08", order());
		expect(await receive("2026-04-09", shipping())).toMatchObject({
			held: true,
			result: "No matching order"
		});
		expect(await allOrders()).toMatchObject([{ status: "Placed", parcels: [] }]);
	});

	it("asks when two orders of the same days have it", async () => {
		await receive("2026-04-08", order({ orderDate: "2026-04-08" }));
		await receive("2026-04-08", order2026());
		for (const reading of [shipping(), receipt()]) {
			expect(await receive("2026-04-09", reading)).toMatchObject({
				held: true,
				result: "More than one matching order"
			});
		}
	});

	it("starts an order from a receipt, and gives it its number later", async () => {
		expect(await receive("2026-04-10", receipt())).toMatchObject({ held: false });
		const later = order({ orderDate: "2026-04-08" });
		expect(await receive("2026-04-11", later)).toMatchObject({ held: false });
		expect(await allOrders()).toMatchObject([
			{ orderNumber: "1963069", orderKey: "mcmastercarr/1963069", poNumber: PO }
		]);
	});
});

describe("an order stored under its purchase order", () => {
	const legacy = () => order({ orderNumber: PO, poNumber: undefined });

	it("takes the vendor's number from an email of the same days", async () => {
		await receive("2024-04-08", legacy());
		expect(await receive("2024-04-09", shipping({ orderNumber: "1963069" }))).toMatchObject({
			held: false
		});
		expect(await allOrders()).toMatchObject([
			{ orderNumber: "1963069", orderKey: "mcmastercarr/1963069", poNumber: PO, status: "Shipped" }
		]);
	});

	it("is left alone by an order two years later", async () => {
		await receive("2024-04-08", legacy());
		await receive("2026-04-08", order2026());
		expect(await allOrders()).toMatchObject([{ orderNumber: PO }, { orderNumber: "5510610" }]);
	});

	it("is not renamed when the newer order's email is taken off it", async () => {
		await receive("2024-04-08", legacy());
		const { id } = await receive("2026-04-09", {
			...shipping({ poNumber: undefined }),
			orderNumber: PO,
			orderDate: "2024-04-08"
		});
		expect((await allOrders())[0].parcels).toHaveLength(1);
		const fixed = shipping({ orderNumber: "5510610", orderDate: "2026-04-08" });
		expect(await save(id, fixed)).toMatchObject({ ok: true });
		expect(await allOrders()).toMatchObject([
			{ orderNumber: PO, status: "Placed", parcels: [] },
			{ orderNumber: "5510610", status: "Shipped", parcels: [{ trackingKey: "1z1" }] }
		]);
	});
});

describe("any vendor's order number used again", () => {
	const rev = { vendor: "REV Robotics", poNumber: undefined, orderNumber: "S-1" };

	it("holds an undated email that comes long after the order", async () => {
		await receive("2024-04-08", order(rev));
		const late = await receive("2026-04-09", shipping(rev));
		expect(late).toMatchObject({ held: true, result: "Order S-1: too long ago to be sure" });
		expect(late.reason).toContain("from Apr 9, 2026, but order S-1 is from Apr 8, 2024");
		expect(await allOrders()).toMatchObject([{ status: "Placed", parcels: [] }]);
	});

	it("accepts a late email that prints the order's date, or comes within 180 days", async () => {
		await receive("2024-04-08", order(rev));
		expect(await receive("2024-09-30", shipping(rev))).toMatchObject({ held: false });
		const dated = shipping({ ...rev, orderDate: "2024-04-08" });
		expect(await receive("2026-04-09", dated)).toMatchObject({ held: false });
	});
});

it("drops a purchase order with the only email that named it", async () => {
	await receive("2026-04-08", order({ poNumber: null, orderDate: "2026-04-08" }));
	const { id } = await receive("2026-04-09", shipping({ orderNumber: "1963069" }));
	expect(await allOrders()).toMatchObject([{ poNumber: PO }]);
	await save(id, shipping({ orderNumber: "777777" }));
	expect((await allOrders()).find((o) => o.orderNumber === "1963069")?.poNumber).toBeNull();
});

describe("the date of a shipping update", () => {
	const placed = { orderDate: "2026-03-29" };
	const shipped = { orderNumber: "1963069", orderDate: "2026-03-30" };
	const dates = async () => (await allOrders()).map((o) => o.orderDate);

	it("neither holds the email nor changes the order, also when saved again", async () => {
		await receive("2026-03-29", order(placed));
		const { id, held } = await receive("2026-03-30", shipping(shipped));
		expect(held).toBe(false);
		expect(await dates()).toEqual(["2026-03-29"]);
		const parcels = [{ carrier: "UPS", trackingNumber: "1Z2" }];
		expect(await save(id, shipping({ ...shipped, parcels }))).toMatchObject({ ok: true });
		expect(await dates()).toEqual(["2026-03-29"]);
	});

	it("does not get in the way of the receipt that comes later", async () => {
		await receive("2026-03-30", shipping(shipped));
		expect(await dates()).toEqual([null]);
		expect(await receive("2026-03-31", order(placed))).toMatchObject({ held: false });
		expect(await dates()).toEqual(["2026-03-29"]);
	});

	it("counts when an admin types it", async () => {
		const { id } = await receive("2026-03-30", shipping(shipped));
		await save(id, shipping({ ...shipped, ...placed }));
		expect(await dates()).toEqual(["2026-03-29"]);
	});
});
