import { describe, expect, it } from "vitest";
import * as table from "$lib/server/db/schema";
import type { Reading } from "$lib/orders/types";
import { findOrCreateVendor, findOrder, loadOrder } from "./store";
import { createTestDb } from "./testDb";

const now = new Date("2026-12-19T12:00:00Z");
const reading = (patch: Partial<Reading>): Reading => ({
	type: "shipping",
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
	...patch
});
const parcel = { carrier: "UPS", trackingNumber: "1Z 999" };

async function addOrder(
	db: ReturnType<typeof createTestDb>,
	orderNumber: string | null,
	orderKey: string | null,
	trackingNumber?: string
) {
	const vendor = await findOrCreateVendor(db, "AndyMark");
	const [order] = await db
		.insert(table.orders)
		.values({ vendorId: vendor.id, orderNumber, orderKey, createdAt: now, updatedAt: now })
		.returning();
	if (trackingNumber) {
		await db.insert(table.orderParcels).values({
			orderId: order.id,
			trackingNumber,
			trackingKey: trackingNumber.toLowerCase().replace(/\W/g, ""),
			createdAt: now
		});
	}
	return order.id;
}

describe("findOrCreateVendor", () => {
	it("finds the same vendor however it is written and keeps its sources", async () => {
		const db = createTestDb();
		const first = await findOrCreateVendor(db, "AndyMark, Inc.", "andymark.com");
		const again = await findOrCreateVendor(db, "andymark", "other.com");
		expect(again.id).toBe(first.id);
		expect(again.emailSources).toBe("andymark.com");
		expect(again.name).toBe("AndyMark, Inc.");
	});

	it("leaves sources blank for public mailboxes and shared senders", async () => {
		const db = createTestDb();
		const domains = ["gmail.com", "Outlook.com", "yahoo.com", "icloud.com", "email.shopify.com"];
		domains.push("t.shopifyemail.com", "shipstation.com", "vify.io");
		for (const [n, domain] of [...domains, "squareup.com", "paypal.com", "stripe.com"].entries()) {
			expect((await findOrCreateVendor(db, `Vendor ${n}`, domain)).emailSources).toBe("");
		}
		expect((await findOrCreateVendor(db, "Other", "notgmail.com")).emailSources).toBe(
			"notgmail.com"
		);
	});
});

describe("findOrder", () => {
	it("finds by vendor and number, with its items and parcels", async () => {
		const db = createTestDb();
		const id = await addOrder(db, "S-1", "andymark/s1", "1Z999");
		const found = await findOrder(db, reading({ orderNumber: "#s1" }), "2026-12-19");
		expect(found).toMatchObject({ id, vendor: { name: "AndyMark" }, items: [] });
		expect(found?.parcels).toHaveLength(1);
		expect(
			await findOrder(db, reading({ orderNumber: "S-1", vendor: "REV" }), "2026-12-19")
		).toBeNull();
		expect(await loadOrder(db, "nope")).toBeNull();
	});

	it("finds by tracking number when there is no order number", async () => {
		const db = createTestDb();
		const id = await addOrder(db, "S-1", "andymark/s1", "1Z999");
		expect((await findOrder(db, reading({ parcels: [parcel] }), "2026-12-19"))?.id).toBe(id);
		expect(
			(
				await findOrder(
					db,
					reading({ vendor: "UPS", orderNumber: "S1", parcels: [parcel] }),
					"2026-12-19"
				)
			)?.id
		).toBe(id);
	});

	it("does not take another order's number for this one because they share a parcel", async () => {
		const db = createTestDb();
		await addOrder(db, "S-1", "andymark/s1", "1Z999");
		expect(
			await findOrder(db, reading({ orderNumber: "S-2", parcels: [parcel] }), "2026-12-19")
		).toBeNull();
	});

	it("finds by a long number, for shipping updates only", async () => {
		const db = createTestDb();
		const number = "9".repeat(80);
		const id = await addOrder(db, number, `andymark/${number}`);
		const update = reading({ vendor: "", orderNumber: number });
		expect((await findOrder(db, update, "2026-12-19"))?.id).toBe(id);
		expect((await findOrder(db, { ...update, vendor: "FedEx" }, "2026-12-19"))?.id).toBe(id);
		expect(await findOrder(db, { ...update, type: "order" }, "2026-12-19")).toBeNull();
	});

	it("finds by number alone when the vendor is blank and only one order fits", async () => {
		const db = createTestDb();
		const id = await addOrder(db, "S-1", "andymark/s1");
		expect(
			(await findOrder(db, reading({ vendor: "", orderNumber: "S-1" }), "2026-12-19"))?.id
		).toBe(id);
		await addOrder(db, "S-1", "rev/s1");
		expect(
			await findOrder(db, reading({ vendor: "", orderNumber: "S-1" }), "2026-12-19")
		).toBeNull();
	});
});
