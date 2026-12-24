import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import type { Reading } from "$lib/orders/types";
import { addUser, createTestDb } from "$lib/server/orders/testDb";
import { actions, load } from "./+page.server";
import { load as layoutLoad } from "./+layout.server";

const { syncOrders, lastChecked, refreshParcels } = vi.hoisted(() => ({
	syncOrders: vi.fn(),
	lastChecked: vi.fn(),
	refreshParcels: vi.fn()
}));
vi.mock("$lib/server/orders/sync", () => ({ syncOrders, lastChecked }));
vi.mock("$lib/server/orders/easypost", () => ({ refreshParcels }));

const NOW = new Date();
let db: DbInstance;
beforeEach(async () => {
	vi.clearAllMocks();
	lastChecked.mockResolvedValue(null);
	syncOrders.mockResolvedValue({
		ok: true,
		message: "2 new emails.",
		found: 2,
		read: 2,
		waiting: 0
	});
	db = createTestDb();
	await db.insert(table.orderVendors).values({ id: "v", name: "V", nameKey: "v", createdAt: NOW });
	for (const status of ["Placed", "Delivered"]) {
		await db.insert(table.orders).values({
			id: status,
			vendorId: "v",
			orderDate: NOW.toISOString().slice(0, 10),
			status,
			createdAt: NOW,
			updatedAt: new Date(0)
		});
	}
});

const env = { EASYPOST_API_KEY: "key" };
const event = (role: string | null, body: Record<string, string> = {}, path = "/orders") => {
	const form = new FormData();
	for (const [k, v] of Object.entries(body)) form.set(k, v);
	return {
		locals: { db, user: role ? addUser(db, role) : null },
		url: new URL(`http://localhost${path}`),
		request: new Request("http://localhost/orders", { method: "POST", body: form }),
		platform: { env },
		fetch: vi.fn()
	} as never;
};
const statuses = async () =>
	(await db.select().from(table.orders)).map((o) => [o.id, o.status, o.arrivedBy, o.version]);

describe("orders access", () => {
	const calls: [string, (e: never) => unknown][] = [
		["page load", (e) => load(e)],
		["layout load", (e) => layoutLoad(e)],
		["check", (e) => actions.check(e)],
		["arrived", (e) => actions.arrived(e)],
		["arrivedBefore", (e) => actions.arrivedBefore(e)],
		["undoArrived", (e) => actions.undoArrived(e)]
	];
	it.each(calls)("refuses parents and signed-out visitors: %s", async (_, call) => {
		const run = async (role: string | null) => call(event(role, { id: "Placed" }));
		await expect(run("parent")).rejects.toMatchObject({ status: 403 });
		await expect(run(null)).rejects.toMatchObject({ status: 401 });
		expect(syncOrders).not.toHaveBeenCalled();
	});

	it.each(["mentor", "user"])(
		"refuses admin actions from a %s and changes nothing",
		async (role) => {
			await expect(actions.check(event(role))).rejects.toMatchObject({ status: 403 });
			await expect(actions.arrived(event(role, { id: "Placed" }))).rejects.toMatchObject({
				status: 403
			});
			await expect(actions.undoArrived(event(role, { id: "Delivered" }))).rejects.toMatchObject({
				status: 403
			});
			await expect(
				actions.arrivedBefore(event(role, { before: "2026-01-01" }))
			).rejects.toMatchObject({ status: 403 });
			expect(syncOrders).not.toHaveBeenCalled();
			expect(refreshParcels).not.toHaveBeenCalled();
			expect(await statuses()).toEqual([
				["Placed", "Placed", null, 0],
				["Delivered", "Delivered", null, 0]
			]);
		}
	);
});

describe("orders loads", () => {
	it("gives a student the orders and parts", async () => {
		const data = (await load(event("user", {}, "/orders?open=Placed"))) as Record<string, unknown>;
		expect(data).toMatchObject({ older: false, open: "Placed", hasOlder: false, parts: [] });
		expect(data.orders).toHaveLength(2);
		expect(data.today).toMatch(/^\d{4}-\d\d-\d\d$/);
	});

	it("gives the layout who is here, what waits and when Gmail was checked", async () => {
		await db.insert(table.orderEmails).values({
			gmailId: "g",
			fromAddress: "a@example.com",
			subject: "s",
			receivedAt: NOW,
			bodyText: "",
			status: "Needs review",
			createdAt: NOW
		});
		lastChecked.mockResolvedValue(new Date(Date.now() - 12 * 60_000));
		expect(await layoutLoad(event("admin"))).toMatchObject({
			isAdmin: true,
			toReview: 1,
			checkedText: "Gmail checked 12 min ago",
			name: expect.stringMatching(/.+/)
		});
		expect(await layoutLoad(event("mentor"))).toMatchObject({ isAdmin: false });
	});
});

describe("check", () => {
	it("syncs a few emails, refreshes parcels and returns the message", async () => {
		expect(await actions.check(event("admin"))).toEqual({ message: "2 new emails." });
		expect(syncOrders).toHaveBeenCalledWith(expect.objectContaining({ db, env, maxRead: 5 }));
		expect(refreshParcels).toHaveBeenCalledWith(db, expect.any(Function), "key");
		expect(syncOrders.mock.invocationCallOrder[0]).toBeLessThan(
			refreshParcels.mock.invocationCallOrder[0]
		);
	});

	it("still refreshes parcels when Gmail fails, and reports the failure", async () => {
		syncOrders.mockResolvedValue({ ok: false, message: "Gmail needs to be connected again." });
		expect(await actions.check(event("admin"))).toMatchObject({
			status: 502,
			data: { message: "Gmail needs to be connected again." }
		});
		expect(refreshParcels).toHaveBeenCalledOnce();
	});
});

describe("arrived", () => {
	it("marks an order delivered once, with the admin's name", async () => {
		const first = event("admin", { id: "Placed" }) as { locals: App.Locals };
		const name = first.locals.user!.username.split("@")[0];
		expect(await actions.arrived(first as never)).toEqual({ orderId: "Placed" });
		expect(await statuses()).toContainEqual(["Placed", "Delivered", name, 1]);

		for (const id of ["Placed", "Delivered", "nothing", ""]) {
			expect(await actions.arrived(event("admin", { id }))).toMatchObject({
				status: 409,
				data: { orderId: id, message: expect.stringContaining("already") }
			});
		}
		expect(await statuses()).toEqual([
			["Placed", "Delivered", name, 1],
			["Delivered", "Delivered", null, 0]
		]);
	});
});

describe("arrivedBefore", () => {
	const add = (id: string, over: Partial<typeof table.orders.$inferInsert> = {}) =>
		db.insert(table.orders).values({
			id,
			vendorId: "v",
			status: "Shipped",
			createdAt: NOW,
			updatedAt: new Date(0),
			...over
		});

	it("marks only open orders from before the day, tracked or not, and counts the same", async () => {
		await add("old", { orderDate: "2024-03-01" });
		await add("same day", { orderDate: "2024-04-01" });
		await add("by email");
		await add("no day");
		await db.insert(table.orderParcels).values({
			orderId: "old",
			trackingNumber: "1Z1",
			trackingKey: "1z1",
			status: "in_transit",
			createdAt: NOW
		});
		const [mail] = await db
			.insert(table.orderEmails)
			.values({
				gmailId: "g",
				fromAddress: "a@example.com",
				subject: "s",
				receivedAt: new Date("2024-03-31T17:00:00Z"),
				bodyText: "",
				createdAt: NOW
			})
			.returning();
		await db
			.insert(table.orderEmailLinks)
			.values({ emailId: mail.id, orderId: "by email", did: "Created the order", applied: true });

		const { openDays } = (await load(event("admin"))) as { openDays: string[] };
		expect(openDays.filter((day) => day < "2024-04-01").sort()).toEqual([
			"2024-03-01",
			"2024-03-31"
		]);
		expect(await load(event("user"))).toMatchObject({ openDays: [] });

		expect(await actions.arrivedBefore(event("admin", { before: "2024-04-01" }))).toEqual({
			bulk: "Marked 2 orders as arrived."
		});
		const marked = (await db.select().from(table.orders)).filter((o) => o.arrivedBy);
		expect(marked.map((o) => [o.id, o.status, o.version, o.updatedAt.getTime()])).toEqual([
			["old", "Delivered", 1, 0],
			["by email", "Delivered", 1, 0]
		]);
		expect(await db.select().from(table.orderParcels)).toMatchObject([{ status: "in_transit" }]);
	});

	it.each(["", "soon", "2999-01-01"])("refuses the date %j", async (before) => {
		expect(await actions.arrivedBefore(event("admin", { before }))).toMatchObject({ status: 400 });
		expect(await statuses()).toContainEqual(["Placed", "Placed", null, 0]);
	});
});

describe("undoArrived", () => {
	const mark = () => actions.arrived(event("admin", { id: "Placed" }));
	const undo = (id = "Placed") => actions.undoArrived(event("admin", { id }));
	const order = async () => (await db.select().from(table.orders)).find((o) => o.id === "Placed")!;
	const addParcel = (trackingKey: string, status: string) =>
		db.insert(table.orderParcels).values({
			orderId: "Placed",
			trackingNumber: trackingKey,
			trackingKey,
			status,
			createdAt: NOW
		});
	async function addEmail(over: Partial<Reading>, applied = true) {
		const reading: Reading = {
			type: "shipping",
			vendor: "V",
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
		};
		const id = crypto.randomUUID();
		await db.insert(table.orderEmails).values({
			id,
			gmailId: id,
			fromAddress: "a@example.com",
			subject: "s",
			receivedAt: NOW,
			bodyText: "",
			status: "Read",
			readings: [reading],
			createdAt: NOW
		});
		await db
			.insert(table.orderEmailLinks)
			.values({ emailId: id, orderId: "Placed", did: "x", applied });
	}

	it("puts the order back as it was, however long it had been quiet", async () => {
		await mark();
		expect(await undo()).toEqual({ orderId: "Placed" });
		expect(await order()).toMatchObject({
			status: "Placed",
			arrivedBy: null,
			version: 2,
			updatedAt: new Date(0)
		});
	});

	it("goes by the parcels, also when the carrier spoke after the mark", async () => {
		await addParcel("a", "delivered");
		await addParcel("b", "in_transit");
		await mark();
		await undo();
		expect(await order()).toMatchObject({ status: "Shipped", arrivedBy: null });

		await mark();
		await db.update(table.orderParcels).set({ status: "delivered" });
		await undo();
		expect(await order()).toMatchObject({ status: "Delivered", arrivedBy: null });
	});

	it("goes by the emails that were used when there is no parcel", async () => {
		await addEmail({ type: "shipping" });
		await addEmail({ delivered: true }, false);
		await mark();
		await undo();
		expect(await order()).toMatchObject({ status: "Shipped", arrivedBy: null });
	});

	it("refuses an order nobody marked as arrived", async () => {
		for (const id of ["Placed", "Delivered", "nothing", ""]) {
			expect(await undo(id)).toMatchObject({
				status: 409,
				data: { orderId: id, message: expect.stringContaining("Reload") }
			});
		}
		expect(await statuses()).toEqual([
			["Placed", "Placed", null, 0],
			["Delivered", "Delivered", null, 0]
		]);
	});
});
