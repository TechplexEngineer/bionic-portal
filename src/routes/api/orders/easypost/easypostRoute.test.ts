import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { orderParcels, orderVendors, orders } from "$lib/server/db/schema";
import { createTestDb } from "$lib/server/orders/testDb";
import { POST } from "./+server";

const SECRET = "whsec ü";
const sign = (body: string) =>
	"hmac-sha256-hex=" + createHmac("sha256", SECRET.normalize("NFKD")).update(body).digest("hex");

async function setup() {
	const db = createTestDb();
	const now = new Date();
	await db.insert(orderVendors).values({ id: "v", name: "V", nameKey: "v", createdAt: now });
	await db.insert(orders).values({
		id: "o",
		vendorId: "v",
		orderDate: "2026-12-15",
		createdAt: now,
		updatedAt: now
	});
	await db.insert(orderParcels).values({
		id: "p",
		orderId: "o",
		trackingNumber: "1Z999",
		trackingKey: "1z999",
		createdAt: now
	});
	return db;
}

const result = {
	object: "Tracker",
	id: "trk_1",
	tracking_code: "1Z999",
	status: "in_transit",
	updated_at: "2026-12-18T10:00:00Z"
};

function call(
	db: unknown,
	body: string,
	opts: { signature?: string | null; env?: Record<string, string> } = {}
) {
	const headers = new Headers();
	const signature = opts.signature === undefined ? sign(body) : opts.signature;
	if (signature !== null) headers.set("X-Hmac-Signature", signature);
	return POST({
		request: new Request("https://portal.example.org/api/orders/easypost", {
			method: "POST",
			headers,
			body
		}),
		// No user: the webhook is called by EasyPost, not a signed-in person.
		locals: { db, user: null },
		platform: { env: opts.env ?? { EASYPOST_WEBHOOK_SECRET: SECRET } }
	} as never);
}

const payload = (over: Record<string, unknown> = {}) =>
	JSON.stringify({ description: "tracker.updated", result, ...over });

describe("POST /api/orders/easypost", () => {
	it("saves a signed tracker with no login", async () => {
		const db = await setup();
		const res = await call(db, payload());
		expect(res.status).toBe(200);
		const [p] = await db.select().from(orderParcels);
		expect(p).toMatchObject({ easypostId: "trk_1", status: "in_transit" });
		const [o] = await db.select().from(orders);
		expect(o.status).toBe("Shipped");
	});

	it("answers 503 without a secret, 401 for a bad or missing signature", async () => {
		const db = await setup();
		expect((await call(db, payload(), { env: {} })).status).toBe(503);
		expect((await call(db, payload(), { signature: "hmac-sha256-hex=00" })).status).toBe(401);
		expect((await call(db, payload(), { signature: null })).status).toBe(401);
		const [p] = await db.select().from(orderParcels);
		expect(p.easypostId).toBeNull();
	});

	it("refuses a body over 256 KB before checking its signature", async () => {
		const db = await setup();
		const sized = (bytes: number) => payload({ pad: "é".repeat(bytes / 2) });
		const digest = vi.spyOn(crypto.subtle, "importKey");
		expect((await call(db, sized(256 * 1024))).status).toBe(413);
		expect(digest).not.toHaveBeenCalled();
		digest.mockRestore();
		expect((await call(db, sized(200 * 1024))).status).toBe(200);
	});

	it("answers 400 for signed text that is not JSON", async () => {
		expect((await call(await setup(), "not json")).status).toBe(400);
	});

	it("ignores other events and objects with 200", async () => {
		const db = await setup();
		const other = payload({ description: "batch.created" });
		const notTracker = payload({ result: { ...result, object: "Batch" } });
		const broken = payload({ result: { object: "Tracker", id: "trk_1" } });
		for (const body of [other, notTracker, broken, "null"]) {
			expect((await call(db, body)).status).toBe(200);
		}
		const [p] = await db.select().from(orderParcels);
		expect(p.easypostId).toBeNull();
	});

	it("answers 200 for an unknown parcel", async () => {
		const db = await setup();
		const body = payload({ result: { ...result, id: "trk_z", tracking_code: "NOPE" } });
		expect((await call(db, body)).status).toBe(200);
	});

	it("answers 500 when the database fails, so EasyPost retries", async () => {
		const db = {
			select: () => {
				throw new Error("D1 down");
			}
		};
		expect((await call(db, payload())).status).toBe(500);
	});
});
