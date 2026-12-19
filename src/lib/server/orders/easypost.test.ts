import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
	orderEmailLinks,
	orderEmails,
	orderParcels,
	orderVendors,
	orders
} from "$lib/server/db/schema";
import {
	createTracker,
	getTracker,
	refreshParcels,
	registerParcels,
	saveTracker,
	verifySignature,
	type Tracker
} from "./easypost";
import { createTestDb } from "./testDb";

const NOW = new Date("2026-12-19T12:00:00Z");

async function seed(
	opts: { orderDate?: string; status?: string; arrivedBy?: string | null; parcels?: string[] } = {}
) {
	const db = createTestDb();
	await db
		.insert(orderVendors)
		.values({ id: "v1", name: "UPS Store", nameKey: "upsstore", createdAt: NOW });
	await db.insert(orders).values({
		id: "o1",
		vendorId: "v1",
		orderNumber: "1",
		orderKey: "upsstore/1",
		orderDate: opts.orderDate ?? "2026-12-15",
		status: opts.status ?? "Placed",
		arrivedBy: opts.arrivedBy ?? null,
		createdAt: NOW,
		updatedAt: NOW
	});
	for (const [i, n] of (opts.parcels ?? ["1Z 999"]).entries()) {
		await db.insert(orderParcels).values({
			id: `p${i + 1}`,
			orderId: "o1",
			carrier: "UPS",
			trackingNumber: n,
			trackingKey: n.toLowerCase().replace(/[^a-z0-9]/g, ""),
			createdAt: new Date(NOW.getTime() + i)
		});
	}
	return db;
}

const tracker = (over: Record<string, unknown> = {}): Tracker =>
	({
		id: "trk_1",
		tracking_code: "1Z999",
		carrier: "UPS",
		status: "in_transit",
		est_delivery_date: null,
		carrier_detail: null,
		tracking_details: [],
		public_url: "https://track.easypost.com/x",
		updated_at: "2026-12-18T10:00:00Z",
		...over
	}) as Tracker;

const parcel = async (db: Awaited<ReturnType<typeof seed>>, id = "p1") =>
	(await db.select().from(orderParcels).where(eq(orderParcels.id, id)))[0];
const order = async (db: Awaited<ReturnType<typeof seed>>) =>
	(await db.select().from(orders).where(eq(orders.id, "o1")))[0];

describe("verifySignature", () => {
	const body = '{"description":"tracker.updated"}';
	const secret = "sécrét ﬁ ①";
	const sign = (s: string, b = body) =>
		"hmac-sha256-hex=" + createHmac("sha256", s.normalize("NFKD")).update(b).digest("hex");

	it("accepts the signature node computes, with a non-ASCII secret", async () => {
		expect(await verifySignature(body, sign(secret), secret)).toBe(true);
	});

	it("refuses a tampered body, wrong secret, missing or malformed header", async () => {
		expect(await verifySignature(body + " ", sign(secret), secret)).toBe(false);
		expect(await verifySignature(body, sign("other"), secret)).toBe(false);
		expect(await verifySignature(body, null, secret)).toBe(false);
		expect(await verifySignature(body, "", secret)).toBe(false);
		expect(await verifySignature(body, sign(secret).slice(16), secret)).toBe(false);
		expect(await verifySignature(body, sign(secret).slice(0, -1), secret)).toBe(false);
	});
});

describe("createTracker and getTracker", () => {
	const reply = (t: unknown, status = 200) => new Response(JSON.stringify(t), { status });

	it("posts the tracking code with Basic auth and a mapped carrier", async () => {
		const fn = vi.fn(async () => reply(tracker()));
		const t = await createTracker(fn as never, "KEY", { trackingNumber: "1Z999", carrier: "dhl" });
		expect(t.id).toBe("trk_1");
		const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.easypost.com/v2/trackers");
		expect(init.method).toBe("POST");
		expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("KEY:")}`);
		expect(JSON.parse(String(init.body))).toEqual({
			tracker: { tracking_code: "1Z999", carrier: "DHLExpress" }
		});
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it("omits carriers it does not know", async () => {
		const fn = vi.fn(async () => reply(tracker()));
		await createTracker(fn as never, "K", { trackingNumber: "1", carrier: "Pilot Freight" });
		const body = JSON.parse(String((fn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
		expect(body.tracker).toEqual({ tracking_code: "1" });
	});

	it("rejects errors and unreadable trackers without quoting the answer", async () => {
		const bad = vi.fn(async () => reply({ error: "LEAKY" }, 422));
		const err = await createTracker(bad as never, "K", { trackingNumber: "1" }).catch((e) => e);
		expect(err.message).not.toContain("LEAKY");
		const odd = vi.fn(async () => reply({ id: "trk", updated_at: "nope" }));
		await expect(getTracker(odd as never, "K", "trk")).rejects.toThrow();
	});

	it("gets a tracker by id", async () => {
		const fn = vi.fn(async () => reply(tracker()));
		await getTracker(fn as never, "K", "trk_1");
		expect((fn.mock.calls[0] as unknown as [string])[0]).toBe(
			"https://api.easypost.com/v2/trackers/trk_1"
		);
	});
});

describe("saveTracker", () => {
	it("updates the parcel by tracking key and moves the order to Shipped", async () => {
		const db = await seed();
		const n = await saveTracker(
			db,
			tracker({ carrier_detail: { est_delivery_date_local: "2026-12-21" } })
		);
		expect(n).toBe(1);
		expect(await parcel(db)).toMatchObject({
			easypostId: "trk_1",
			status: "in_transit",
			estDelivery: "2026-12-21",
			publicUrl: "https://track.easypost.com/x",
			deliveredOn: null
		});
		expect((await order(db)).status).toBe("Shipped");
	});

	it("raises the order's version only when it changes the order", async () => {
		const db = await seed();
		await saveTracker(db, tracker());
		expect(await order(db)).toMatchObject({ status: "Shipped", version: 1 });
		const later = { status: "out_for_delivery", updated_at: "2026-12-18T12:00:00Z" };
		expect(await saveTracker(db, tracker(later))).toBe(1);
		expect((await order(db)).version).toBe(1);
	});

	it("takes the delivery day from the last delivered detail as a New York date", async () => {
		const db = await seed();
		await saveTracker(
			db,
			tracker({
				status: "delivered",
				tracking_details: [
					{ status: "delivered", datetime: "2026-12-17T10:00:00Z" },
					{ status: "delivered", datetime: "2026-12-18T02:30:00Z" },
					{ status: "in_transit", datetime: "2026-12-19T00:00:00Z" }
				]
			})
		);
		expect((await parcel(db)).deliveredOn).toBe("2026-12-17");
		expect((await order(db)).status).toBe("Delivered");
	});

	it("falls back to est_delivery_date, keeping the date of a midnight UTC estimate", async () => {
		const db = await seed();
		await saveTracker(db, tracker({ est_delivery_date: "2026-12-22T00:00:00Z" }));
		expect((await parcel(db)).estDelivery).toBe("2026-12-22");
	});

	it("changes nothing on a repeat or a late webhook", async () => {
		const db = await seed();
		await saveTracker(
			db,
			tracker({ status: "out_for_delivery", updated_at: "2026-12-18T12:00:00Z" })
		);
		const before = await parcel(db);
		await saveTracker(
			db,
			tracker({ status: "out_for_delivery", updated_at: "2026-12-18T12:00:00Z" })
		);
		expect(
			await saveTracker(db, tracker({ status: "pre_transit", updated_at: "2026-12-18T11:00:00Z" }))
		).toBe(0);
		expect(await parcel(db)).toEqual(before);
	});

	it("keeps a delivered parcel delivered, unless it is returned or fails", async () => {
		const db = await seed();
		await saveTracker(
			db,
			tracker({
				status: "delivered",
				tracking_details: [{ status: "delivered", datetime: "2026-12-18T15:00:00Z" }]
			})
		);
		expect(
			await saveTracker(db, tracker({ status: "in_transit", updated_at: "2026-12-19T10:00:00Z" }))
		).toBe(0);
		expect((await parcel(db)).status).toBe("delivered");
		await saveTracker(
			db,
			tracker({ status: "return_to_sender", updated_at: "2026-12-19T11:00:00Z" })
		);
		expect(await parcel(db)).toMatchObject({ status: "return_to_sender", deliveredOn: null });
		expect((await order(db)).status).toBe("Delivered");
	});

	it("ignores a tracker no parcel has", async () => {
		const db = await seed();
		expect(await saveTracker(db, tracker({ id: "trk_x", tracking_code: "NOPE" }))).toBe(0);
		expect((await parcel(db)).easypostId).toBeNull();
		expect((await order(db)).status).toBe("Placed");
	});

	it("is Shipped until every parcel is delivered", async () => {
		const db = await seed({ parcels: ["1Z999", "1Z888"] });
		const delivered = (id: string, code: string) =>
			tracker({
				id,
				tracking_code: code,
				status: "delivered",
				tracking_details: [{ status: "delivered", datetime: "2026-12-18T15:00:00Z" }]
			});
		await saveTracker(db, delivered("trk_1", "1Z999"));
		expect((await order(db)).status).toBe("Shipped");
		await saveTracker(db, delivered("trk_2", "1Z888"));
		expect((await order(db)).status).toBe("Delivered");
	});

	it("reopens a Delivered order for a new parcel, but not for late news or a return", async () => {
		const db = await seed({ status: "Delivered", parcels: ["1Z999", "1Z888"] });
		await db
			.update(orderParcels)
			.set({ status: "delivered", carrierUpdatedAt: new Date("2026-12-17T10:00:00Z") })
			.where(eq(orderParcels.id, "p1"));
		await db.update(orderParcels).set({ status: "delivered" }).where(eq(orderParcels.id, "p2"));
		await saveTracker(db, tracker());
		await saveTracker(db, tracker({ id: "trk_2", tracking_code: "1Z888" }));
		await saveTracker(db, tracker({ status: "return_to_sender" }));
		await saveTracker(
			db,
			tracker({ status: "return_to_sender", updated_at: "2026-12-19T10:00:00Z" })
		);
		expect((await order(db)).status).toBe("Delivered");
		await db.update(orderParcels).set({ status: "unknown" }).where(eq(orderParcels.id, "p2"));
		await saveTracker(db, tracker({ id: "trk_2", tracking_code: "1Z888" }));
		expect((await order(db)).status).toBe("Shipped");
	});

	it.each(["failure", "return_to_sender"])(
		"keeps an order Delivered when the first news of a delivered parcel is a %s",
		async (status) => {
			const db = await seed({ status: "Delivered" });
			await db.update(orderParcels).set({ status: "delivered" });
			await saveTracker(db, tracker({ status }));
			expect((await order(db)).status).toBe("Delivered");
		}
	);

	it("never touches an order an admin marked as arrived", async () => {
		const db = await seed({ status: "Delivered", arrivedBy: "admin1" });
		await saveTracker(db, tracker());
		expect(await order(db)).toMatchObject({ status: "Delivered", arrivedBy: "admin1" });
	});
});

describe("registerParcels", () => {
	it("registers new parcels and stores what EasyPost knows", async () => {
		const db = await seed();
		const fn = vi.fn(async () => new Response(JSON.stringify(tracker())));
		const r = await registerParcels(db, fn as never, "K", "2026-12-19");
		expect(r).toEqual({ registered: 1, failed: 0 });
		expect(await parcel(db)).toMatchObject({ easypostId: "trk_1", status: "in_transit" });
		expect((await order(db)).status).toBe("Shipped");
	});

	it("skips old orders, delivered parcels, registered parcels and exhausted attempts", async () => {
		const db = await seed({ orderDate: "2026-10-01" });
		const fn = vi.fn(async () => new Response(JSON.stringify(tracker())));
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(0);
		await db.update(orders).set({ orderDate: "2026-12-10" });
		await db.update(orderParcels).set({ registerAttempts: 5 });
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(0);
		await db.update(orderParcels).set({ registerAttempts: 0, status: "delivered" });
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(0);
		await db.update(orderParcels).set({ status: "unknown", easypostId: "trk_9" });
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(0);
		expect(fn).not.toHaveBeenCalled();
	});

	it("registers a recent order without a date by its first email", async () => {
		const db = await seed();
		await db.update(orders).set({ orderDate: null });
		const fn = vi.fn(async () => new Response(JSON.stringify(tracker())));
		const mail = (id: string, receivedAt: Date) =>
			db.insert(orderEmails).values({
				id,
				gmailId: id,
				fromAddress: "a@b.com",
				subject: "",
				receivedAt,
				bodyText: "",
				createdAt: NOW
			});
		await mail("old", new Date("2026-10-01T12:00:00Z"));
		await mail("new", new Date("2026-12-10T12:00:00Z"));
		await db.insert(orderEmailLinks).values({ emailId: "old", orderId: "o1", did: "x" });
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(0);
		await db.update(orderEmailLinks).set({ emailId: "new" });
		expect((await registerParcels(db, fn as never, "K", "2026-12-19")).registered).toBe(1);
	});

	it("counts a failed attempt and carries on with the others", async () => {
		const db = await seed({ parcels: ["1Z999", "1Z888", "1Z777"] });
		const fn = vi.fn(async (_u: string, init: RequestInit) => {
			const code = JSON.parse(String(init.body)).tracker.tracking_code;
			if (code === "1Z999") return new Response("boom", { status: 500 });
			if (code === "1Z888") throw new Error("network");
			return new Response(JSON.stringify(tracker({ id: "trk_3", tracking_code: "1Z777" })));
		});
		const r = await registerParcels(db, fn as never, "K", "2026-12-19");
		expect(r).toEqual({ registered: 1, failed: 2 });
		expect((await parcel(db, "p1")).registerAttempts).toBe(1);
		expect((await parcel(db, "p2")).registerAttempts).toBe(1);
		expect(await parcel(db, "p3")).toMatchObject({ easypostId: "trk_3", registerAttempts: 0 });
	});

	it("respects the limit", async () => {
		const db = await seed({ parcels: ["1Z999", "1Z888", "1Z777"] });
		const fn = vi.fn(async () => new Response("no", { status: 500 }));
		await registerParcels(db, fn as never, "K", "2026-12-19", 2);
		expect(fn).toHaveBeenCalledTimes(2);
	});
});

describe("refreshParcels", () => {
	it("skips parcels that are finished and orders a person marked as arrived", async () => {
		const numbers = ["1", "2", "3", "4", "5"];
		const db = await seed({ parcels: numbers });
		const states = ["delivered", "return_to_sender", "failure", "cancelled", "in_transit"];
		for (const [i, status] of states.entries()) {
			await db
				.update(orderParcels)
				.set({ easypostId: `trk_${i}`, status })
				.where(eq(orderParcels.id, `p${i + 1}`));
		}
		const fn = vi.fn(
			async (url: string) => new Response(JSON.stringify(tracker({ id: url.split("/").pop()! })))
		);
		expect(await refreshParcels(db, fn as never, "K")).toEqual({ refreshed: 1, failed: 0 });
		expect(fn.mock.calls[0][0]).toContain("trk_4");
		await db.update(orders).set({ arrivedBy: "Maya", status: "Delivered" });
		expect(await refreshParcels(db, fn as never, "K")).toEqual({ refreshed: 0, failed: 0 });
	});

	it("asks about undelivered parcels, oldest check first, and survives a failure", async () => {
		const db = await seed({ parcels: ["1Z999", "1Z888", "1Z777"] });
		await db
			.update(orderParcels)
			.set({ easypostId: "trk_a", carrierUpdatedAt: new Date(3000) })
			.where(eq(orderParcels.id, "p1"));
		await db
			.update(orderParcels)
			.set({ easypostId: "trk_b", carrierUpdatedAt: new Date(1000) })
			.where(eq(orderParcels.id, "p2"));
		await db
			.update(orderParcels)
			.set({ easypostId: "trk_c", status: "delivered" })
			.where(eq(orderParcels.id, "p3"));
		const asked: string[] = [];
		const fn = vi.fn(async (url: string) => {
			asked.push(url.split("/").pop()!);
			if (url.endsWith("trk_b")) return new Response("x", { status: 500 });
			return new Response(
				JSON.stringify(tracker({ id: "trk_a", updated_at: "2026-12-19T09:00:00Z" }))
			);
		});
		const r = await refreshParcels(db, fn as never, "K");
		expect(asked).toEqual(["trk_b", "trk_a"]);
		expect(r).toEqual({ refreshed: 1, failed: 1 });
		expect((await parcel(db, "p1")).status).toBe("in_transit");
	});
});
