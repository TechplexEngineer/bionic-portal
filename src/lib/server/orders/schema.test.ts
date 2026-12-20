import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as table from "$lib/server/db/schema";
import { createTestDb, addUser } from "./testDb";
import { inChunks, runBatch } from "./batch";

const now = new Date("2026-12-19T12:00:00Z");

async function seedOrder(db: ReturnType<typeof createTestDb>, orderKey: string | null) {
	const [vendor] = await db
		.insert(table.orderVendors)
		.values({ name: "DigiKey", nameKey: crypto.randomUUID(), createdAt: now })
		.returning();
	const [order] = await db
		.insert(table.orders)
		.values({ vendorId: vendor.id, orderKey, createdAt: now, updatedAt: now })
		.returning();
	return { vendor, order };
}

describe("orders schema", () => {
	it("inserts and reads one row of every table", async () => {
		const db = createTestDb();
		const user = addUser(db, "user");
		const { vendor, order } = await seedOrder(db, "digikey/123");
		expect(order.status).toBe("Placed");
		expect(vendor.emailSources).toBe("");

		await db
			.insert(table.orderItems)
			.values({ orderId: order.id, position: 0, name: "Resistor", qty: 3, unitCents: 12.34 });
		await db.insert(table.orderParcels).values({
			orderId: order.id,
			trackingNumber: "1Z 999",
			trackingKey: "1z999",
			createdAt: now
		});
		const [email] = await db
			.insert(table.orderEmails)
			.values({
				gmailId: "g1",
				fromAddress: "a@b.c",
				subject: "Hi",
				receivedAt: now,
				bodyText: "body",
				createdAt: now
			})
			.returning();
		await db.insert(table.orderEmailAttachments).values({
			emailId: email.id,
			filename: "a.pdf",
			contentType: "application/pdf",
			size: 4,
			r2Key: "k"
		});
		await db
			.insert(table.orderEmailLinks)
			.values({ emailId: email.id, orderId: order.id, did: "created" });
		await db.insert(table.partRequests).values({
			item: "Bolts",
			qty: 10,
			requestedBy: user.id,
			requestedByName: "Pat",
			createdAt: now
		});

		const [item] = await db.select().from(table.orderItems);
		expect(item.unitCents).toBe(12.34);
		expect(item.sku).toBe("");
		const [parcel] = await db.select().from(table.orderParcels);
		expect(parcel.status).toBe("unknown");
		expect(parcel.registerAttempts).toBe(0);
		const [readEmail] = await db.select().from(table.orderEmails);
		expect(readEmail.readings).toEqual([]);
		expect(readEmail.status).toBe("New");
		expect(readEmail.version).toBe(1);
		const [link] = await db.select().from(table.orderEmailLinks);
		expect(link.applied).toBe(true);
		const [request] = await db.select().from(table.partRequests);
		expect(request.rejectedLines).toEqual([]);
		expect(request.removedAt).toBeNull();
		expect((await db.select().from(table.orderEmailAttachments)).length).toBe(1);
	});

	it("rejects a duplicate orderKey but allows several null keys", async () => {
		const db = createTestDb();
		const { vendor } = await seedOrder(db, "digikey/1");
		const insert = (orderKey: string | null) =>
			db
				.insert(table.orders)
				.values({ vendorId: vendor.id, orderKey, createdAt: now, updatedAt: now });
		await expect(insert("digikey/1")).rejects.toThrow();
		await insert(null);
		await insert(null);
		const rows = await db.select().from(table.orders);
		expect(rows.length).toBe(3);
	});

	it("deleting an order removes its items, parcels and links", async () => {
		const db = createTestDb();
		const { order } = await seedOrder(db, null);
		const [email] = await db
			.insert(table.orderEmails)
			.values({
				gmailId: "g2",
				fromAddress: "a@b.c",
				subject: "s",
				receivedAt: now,
				bodyText: "",
				createdAt: now
			})
			.returning();
		await db.insert(table.orderItems).values({ orderId: order.id, position: 0, name: "x", qty: 1 });
		await db
			.insert(table.orderParcels)
			.values({ orderId: order.id, trackingNumber: "T", trackingKey: "t", createdAt: now });
		await db
			.insert(table.orderEmailLinks)
			.values({ emailId: email.id, orderId: order.id, did: "created" });

		await db.delete(table.orders).where(eq(table.orders.id, order.id));

		expect(await db.select().from(table.orderItems)).toEqual([]);
		expect(await db.select().from(table.orderParcels)).toEqual([]);
		expect(await db.select().from(table.orderEmailLinks)).toEqual([]);
		expect((await db.select().from(table.orderEmails)).length).toBe(1);
	});
});

describe("part requests", () => {
	it("keeps a request with its name and a null requestedBy when the user is deleted", async () => {
		const db = createTestDb();
		const user = addUser(db, "user");
		await db.insert(table.partRequests).values({
			item: "Bolts",
			qty: 2,
			requestedBy: user.id,
			requestedByName: "Pat",
			createdAt: now
		});
		await db.delete(table.user).where(eq(table.user.id, user.id));
		const [request] = await db.select().from(table.partRequests);
		expect(request.requestedBy).toBeNull();
		expect(request.requestedByName).toBe("Pat");
	});
});

describe("batch helpers", () => {
	it("inChunks splits 200 values into 90, 90 and 20", () => {
		const chunks = inChunks(Array.from({ length: 200 }, (_, i) => i));
		expect(chunks.map((chunk) => chunk.length)).toEqual([90, 90, 20]);
	});

	it("runBatch runs statements in order when the database has no batch", async () => {
		const seen: number[] = [];
		const statement = (n: number) => ({
			then: (resolve: (v: number) => void) => (seen.push(n), resolve(n))
		});
		await runBatch({} as never, [statement(1), statement(2)] as never);
		expect(seen).toEqual([1, 2]);
	});

	it("runBatch uses db.batch when present", async () => {
		const calls: unknown[] = [];
		const db = { batch: async (statements: unknown[]) => calls.push(statements) };
		const statements = [{}, {}];
		await runBatch(db as never, statements as never);
		expect(calls).toEqual([statements]);
	});
});
