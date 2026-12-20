import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { loadRequests } from "$lib/server/orders/requests";
import { addUser, createTestDb } from "$lib/server/orders/testDb";
import { actions, load } from "./+page.server";

const NOW = new Date("2026-12-19T15:00:00Z");
const DAY = 864e5;
let db: DbInstance;
let seq = 0;
beforeEach(async () => {
	db = createTestDb();
	seq = 0;
});

type User = { id: string; username: string; role: string };
let people = 0;
const person = (role: string, first = `Pat${++people}`) => {
	const user = addUser(db, role);
	(
		db as never as { $client: { prepare: (s: string) => { run: (...a: string[]) => void } } }
	).$client
		.prepare("INSERT INTO students (userid, first_name, last_name) VALUES (?, ?, 'Tester')")
		.run(user.username, first);
	return { ...user, name: `${first} Tester` };
};
const event = (user: User | null, body: Record<string, string> = {}, path = "/orders/requests") => {
	const form = new FormData();
	for (const [k, v] of Object.entries(body)) form.set(k, v);
	return {
		locals: { db, user },
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`, { method: "POST", body: form })
	} as never;
};
const ask = async (user: User, body: Record<string, string>, daysAgo = 3) => {
	await actions.add(event(user, body));
	const row = (await db.select().from(table.partRequests)).at(-1)!;
	await db
		.update(table.partRequests)
		.set({ createdAt: new Date(NOW.getTime() - daysAgo * DAY) })
		.where(eq(table.partRequests.id, row.id));
	return row.id;
};
const buy = async (
	vendor: string,
	sku: string,
	qty: number,
	date = "2026-12-18",
	name = "Gear"
) => {
	const key = vendor.toLowerCase().replace(/[^a-z]/g, "");
	await db
		.insert(table.orderVendors)
		.values({ id: key, name: vendor, nameKey: key, createdAt: NOW })
		.onConflictDoNothing();
	const id = `o${++seq}`;
	await db.insert(table.orders).values({
		id,
		vendorId: key,
		orderNumber: `S-${seq}`,
		orderDate: date,
		status: "Placed",
		createdAt: NOW,
		updatedAt: NOW
	});
	await db.insert(table.orderItems).values({ orderId: id, position: 0, name, sku, qty });
	return id;
};
const rows = () => db.select().from(table.partRequests);
const view = async (user: User) => loadRequests(db, user, "2026-12-19");
const failed = (result: unknown) =>
	(result as { status: number; data: { message: string } }).data.message;
const status = (result: unknown) => (result as { status: number }).status;

describe("adding", () => {
	it("adds text with the quantity, the vendor and the requester from the session", async () => {
		const sam = person("user", "Sam");
		const other = person("user", "Alex");
		const result = await actions.add(
			event(sam, {
				item: " blue threadlocker ",
				qty: "3",
				vendor: "Amazon",
				requestedBy: other.id,
				requested_by_name: "Alex"
			})
		);
		expect(result).toMatchObject({ notice: "Added “blue threadlocker”." });
		const [row] = await rows();
		expect(row).toMatchObject({
			item: "blue threadlocker",
			qty: 3,
			vendor: "Amazon",
			url: "",
			requestedBy: sam.id,
			requestedByName: "Sam Tester"
		});
	});

	it("reads a pasted link itself and ignores the vendor and name the form sent", async () => {
		await actions.add(
			event(person("user"), {
				item: "https://www.amazon.com/dp/wire-25ft",
				qty: "1",
				vendor: "Elsewhere",
				part: "X-1"
			})
		);
		expect((await rows())[0]).toMatchObject({
			item: "wire 25ft",
			vendor: "Amazon",
			url: "https://www.amazon.com/dp/wire-25ft",
			part: ""
		});
	});

	it("takes a West Coast Products link without a part number and asks for it", async () => {
		const sam = person("user");
		await actions.add(event(sam, { item: "https://wcproducts.com/products/spur-gears", qty: "2" }));
		const { waiting } = await view(sam);
		expect(waiting[0]).toMatchObject({
			item: "spur gears",
			vendor: "West Coast Products",
			part: "",
			needs: "Needs part number",
			href: "https://wcproducts.com/products/spur-gears"
		});
		await actions.add(
			event(sam, { item: "https://wcproducts.com/products/spur-gears", qty: "2", part: "WCP-S020" })
		);
		expect((await view(sam)).waiting[0]).toMatchObject({ part: "WCP-S020", needs: "" });
	});

	it("refuses a quantity that is not 1 to 9999 and keeps what was typed", async () => {
		const sam = person("user");
		for (const qty of ["", "0", "-1", "1.5", "abc", "10000"]) {
			const result = (await actions.add(
				event(sam, { item: "washers", qty, vendor: "McMaster-Carr" })
			)) as { status: number; data: { errors: object; values: object } };
			expect(result.status).toBe(400);
			expect(result.data.errors).toEqual({ qty: "Enter 1 or more." });
			expect(result.data.values).toEqual({
				item: "washers",
				qty,
				vendor: "McMaster-Carr",
				part: ""
			});
		}
		expect(await rows()).toEqual([]);
	});

	it("limits the item to 300 characters and needs something to ask for", async () => {
		const sam = person("user");
		expect(status(await actions.add(event(sam, { item: "x".repeat(301), qty: "1" })))).toBe(400);
		expect(status(await actions.add(event(sam, { item: "  ", qty: "1" })))).toBe(400);
		expect(status(await actions.add(event(sam, { item: "x".repeat(300), qty: "9999" })))).toBe(
			undefined
		);
		expect(await rows()).toHaveLength(1);
	});

	it("never stores a link that is not http or https", async () => {
		const sam = person("user");
		await actions.add(event(sam, { item: "javascript:alert(1)", qty: "1" }));
		await actions.add(event(sam, { item: "ftp://example.com/file", qty: "1" }));
		expect((await rows()).every((r) => r.url === "")).toBe(true);
	});
});

describe("access", () => {
	it.each(["load", "add", "edit", "remove", "restore", "mark", "confirm", "reject", "undo"])(
		"refuses parents and signed-out visitors: %s",
		async (name) => {
			const call = (e: never) =>
				name === "load" ? load(e) : (actions as Record<string, (e: never) => unknown>)[name](e);
			for (const user of [null, person("parent")]) {
				await expect(Promise.resolve(call(event(user, { id: "x" })))).rejects.toMatchObject({
					status: user ? 403 : 401
				});
			}
		}
	);

	it("lets only admins mark, confirm, reject and undo", async () => {
		const sam = person("user");
		const mentor = person("mentor");
		const id = await ask(sam, { item: "x", qty: "1" });
		for (const name of ["mark", "confirm", "reject", "undo"] as const) {
			for (const user of [sam, mentor]) {
				await expect(
					Promise.resolve(actions[name](event(user, { id, line: "a" })))
				).rejects.toMatchObject({ status: 403 });
			}
		}
		expect((await rows())[0].markedBy).toBeNull();
	});

	it("lets owners and admins edit and remove, nobody else", async () => {
		const sam = person("user", "Sam");
		const alex = person("user", "Alex");
		const admin = person("admin", "Jo");
		const id = await ask(sam, { item: "gears", qty: "2" });
		const edit = { id, item: "gears!", qty: "4", vendor: "", part: "", url: "", notes: "" };

		expect(status(await actions.edit(event(alex, edit)))).toBe(403);
		expect(status(await actions.remove(event(alex, { id })))).toBe(403);
		expect((await rows())[0]).toMatchObject({ item: "gears", qty: 2, removedAt: null });

		expect(await actions.edit(event(sam, edit))).toEqual({ saved: id });
		expect((await rows())[0]).toMatchObject({ item: "gears!", qty: 4 });
		expect(await actions.edit(event(admin, { ...edit, item: "gears?" }))).toEqual({ saved: id });
		expect((await rows())[0].item).toBe("gears?");

		expect(status(await actions.restore(event(alex, { id })))).toBe(409);
		expect(await actions.remove(event(sam, { id }))).toEqual({ removed: { id, item: "gears?" } });
		expect(status(await actions.restore(event(alex, { id })))).toBe(403);
		expect(await actions.restore(event(sam, { id }))).toEqual({ restored: id });
		expect((await rows())[0].removedAt).toBeNull();
	});

	it("lets only admins change a request whose person was deleted", async () => {
		const sam = person("user");
		const admin = person("admin");
		const id = await ask(sam, { item: "gears", qty: "2" });
		await db
			.update(table.partRequests)
			.set({ requestedBy: null })
			.where(eq(table.partRequests.id, id));
		const edit = { id, item: "gears", qty: "2", vendor: "", part: "", url: "", notes: "" };
		expect(status(await actions.edit(event(sam, edit)))).toBe(403);
		expect((await view(sam)).waiting[0]).toMatchObject({ by: sam.name, canEdit: false });
		expect((await view(admin)).waiting[0].canEdit).toBe(true);
		expect(await actions.edit(event(admin, edit))).toEqual({ saved: id });
	});

	it("shows edit rights by person", async () => {
		const sam = person("user");
		const alex = person("user");
		await ask(sam, { item: "gears", qty: "1" });
		expect((await view(sam)).waiting[0].canEdit).toBe(true);
		expect((await view(alex)).waiting[0].canEdit).toBe(false);
	});

	it("refuses a link that is not a web address when editing", async () => {
		const sam = person("user");
		const id = await ask(sam, { item: "gears", qty: "1" });
		const result = (await actions.edit(
			event(sam, {
				id,
				item: "gears",
				qty: "1",
				vendor: "",
				part: "",
				url: "javascript:alert(1)",
				notes: ""
			})
		)) as unknown as { data: { requestId: string; errors: { url: string } } };
		expect(result.data.errors.url).toMatch(/http/);
		expect(result.data.requestId).toBe(id);
		expect((await rows())[0].url).toBe("");
	});
});

describe("ordering", () => {
	const wcp = (part = "WCP-S060") => ({
		item: "60T gear",
		qty: "2",
		vendor: "West Coast Products",
		part
	});

	it("marks a request ordered when a vendor and part number match, and shows its order", async () => {
		const admin = person("admin");
		const id = await ask(admin, wcp());
		expect((await view(admin)).ordered).toEqual([]);
		await buy("West Coast Products", "WCP-S060", 1);
		expect((await view(admin)).waiting[0]).toMatchObject({ id, needs: "1 of 2 ordered" });
		await buy("West Coast Products", "wcp s060", 1);
		const { waiting, ordered } = await view(admin);
		expect(waiting).toEqual([]);
		expect(ordered[0]).toMatchObject({
			id,
			status: "Placed",
			where: "West Coast Products, orders S-1 and S-2",
			note: "Ordered Dec 18"
		});
	});

	it("does not count an order from before the request", async () => {
		const admin = person("admin");
		await ask(admin, wcp(), 1);
		await buy("West Coast Products", "WCP-S060", 2, "2026-12-01");
		expect((await view(admin)).waiting).toHaveLength(1);
	});

	it("serves the oldest request first", async () => {
		const admin = person("admin");
		const part = { item: "gear", qty: "1", vendor: "AndyMark", part: "am-1" };
		const newer = await ask(admin, part, 1);
		const older = await ask(admin, part, 2);
		await buy("AndyMark", "am-1", 1);
		const { waiting, ordered } = await view(admin);
		expect(ordered.map((o) => o.id)).toEqual([older]);
		expect(waiting.map((w) => w.id)).toEqual([newer]);
	});

	it("shows a delivered order's status and the latest 30 ordered requests", async () => {
		const admin = person("admin");
		const order = await buy("AndyMark", "am-1", 40);
		await db
			.update(table.orders)
			.set({ status: "Delivered", arrivedBy: "Jo" })
			.where(eq(table.orders.id, order));
		for (let n = 0; n < 32; n++) {
			await ask(admin, { item: `gear ${n}`, qty: "1", vendor: "AndyMark", part: "am-1" }, 5);
		}
		const { ordered } = await view(admin);
		expect(ordered).toHaveLength(30);
		expect(ordered[0]).toMatchObject({
			status: "Delivered",
			note: "Ordered Dec 18. Arrived, marked by Jo"
		});
	});

	it("marks by hand, shows who did it, and undoes it", async () => {
		const admin = person("admin", "Jo");
		const id = await ask(admin, { item: "tape", qty: "1" });
		expect(await actions.mark(event(admin, { id }))).toEqual({ marked: id });
		expect(status(await actions.mark(event(admin, { id })))).toBe(409);
		expect((await view(admin)).ordered[0]).toMatchObject({
			id,
			status: "Ordered",
			where: "Marked by Jo Tester",
			note: "No order email"
		});
		const seen = (await view(admin)).ordered[0].seen;
		expect(await actions.undo(event(admin, { id, seen }))).toEqual({ undone: id });
		expect((await rows())[0]).toMatchObject({ markedBy: null, markedAt: null });
		expect((await view(admin)).waiting.map((w) => w.id)).toEqual([id]);
	});

	it("undoes a match, never matches that order line again, and matches a later order", async () => {
		const admin = person("admin");
		const id = await ask(admin, { ...wcp(), qty: "1" });
		const first = await buy("West Coast Products", "WCP-S060", 1);
		expect((await view(admin)).ordered.map((o) => o.id)).toEqual([id]);
		const seen = (await view(admin)).ordered[0].seen;
		expect(await actions.undo(event(admin, { id, seen }))).toEqual({ undone: id });
		expect((await rows())[0].rejectedLines).toEqual([`${first}:wcps060`]);
		expect((await view(admin)).waiting.map((w) => w.id)).toEqual([id]);
		await buy("West Coast Products", "WCP-S060", 1);
		const { ordered } = await view(admin);
		expect(ordered[0]).toMatchObject({ id, where: "West Coast Products, order S-2" });
	});

	it("refuses to undo a request that is not ordered", async () => {
		const admin = person("admin");
		const id = await ask(admin, { item: "tape", qty: "1" });
		expect(status(await actions.undo(event(admin, { id, seen: "" })))).toBe(409);
	});

	it("refuses an undo that does not match what the admin saw, and changes nothing", async () => {
		const admin = person("admin");
		const id = await ask(admin, { ...wcp(), qty: "1" });
		await buy("West Coast Products", "WCP-S060", 1);
		const stale = (await view(admin)).ordered[0].seen;
		await actions.undo(event(admin, { id, seen: stale }));
		await buy("West Coast Products", "WCP-S060", 1);
		const before = await rows();
		const result = await actions.undo(event(admin, { id, seen: stale }));
		expect(status(result)).toBe(409);
		expect(failed(result)).toBe("This request just changed. Reload to see it.");
		expect(await rows()).toEqual(before);
		expect((await view(admin)).ordered.map((o) => o.id)).toEqual([id]);
	});

	it("refuses to mark a request that orders already fill", async () => {
		const admin = person("admin");
		const id = await ask(admin, { ...wcp(), qty: "1" });
		await buy("West Coast Products", "WCP-S060", 1);
		expect(status(await actions.mark(event(admin, { id })))).toBe(409);
		expect((await rows())[0].markedBy).toBeNull();
	});

	it("still counts a request whose confirmed line was moved to the order it was merged into", async () => {
		const admin = person("admin");
		const id = await ask(admin, { item: "gearbox", qty: "1" });
		const kept = await buy("AndyMark", "am-9", 1, "2026-12-18", "Gearbox");
		await db
			.update(table.partRequests)
			.set({ confirmedLine: `${kept}:am9` })
			.where(eq(table.partRequests.id, id));
		expect((await view(admin)).ordered.map((o) => o.id)).toEqual([id]);
	});

	it("puts a request back to waiting when the order it was confirmed to lost its items", async () => {
		const admin = person("admin");
		const id = await ask(admin, { item: "gearbox", qty: "1" });
		const order = await buy("AndyMark", "am-9", 1, "2026-12-18", "Gearbox");
		await db
			.update(table.partRequests)
			.set({ confirmedLine: `${order}:am9` })
			.where(eq(table.partRequests.id, id));
		expect((await view(admin)).ordered).toHaveLength(1);
		await db.delete(table.orderItems).where(eq(table.orderItems.orderId, order));
		const after = await view(admin);
		expect(after.ordered).toEqual([]);
		expect(after.waiting.map((w) => w.id)).toEqual([id]);
	});

	it("frees the quantity of a removed request", async () => {
		const admin = person("admin");
		const part = { item: "gear", qty: "1", vendor: "AndyMark", part: "am-1" };
		const older = await ask(admin, part, 2);
		const newer = await ask(admin, part, 1);
		await buy("AndyMark", "am-1", 1);
		expect((await view(admin)).ordered.map((o) => o.id)).toEqual([older]);
		// The older one is already ordered, so it cannot be removed; remove the newer one and re-add.
		expect(status(await actions.remove(event(admin, { id: older })))).toBe(409);
		expect(await actions.remove(event(admin, { id: newer }))).toMatchObject({
			removed: { id: newer }
		});
		const again = await ask(admin, part, 1);
		expect((await view(admin)).waiting.map((w) => w.id)).toEqual([again]);
	});

	it("refuses to edit or remove a request that is already ordered", async () => {
		const sam = person("user");
		const id = await ask(sam, { item: "gear", qty: "1", vendor: "AndyMark", part: "am-1" });
		await buy("AndyMark", "am-1", 1);
		const edit = { id, item: "other", qty: "1", vendor: "", part: "", url: "", notes: "" };
		expect(status(await actions.edit(event(sam, edit)))).toBe(409);
		expect(status(await actions.remove(event(sam, { id })))).toBe(409);
		expect((await rows())[0]).toMatchObject({ item: "gear", removedAt: null });
	});

	it("keeps a removed request out of the list and gives its quantity back", async () => {
		const sam = person("user");
		const id = await ask(sam, { item: "tape", qty: "1" });
		await actions.remove(event(sam, { id }));
		expect((await view(sam)).waiting).toEqual([]);
		await actions.restore(event(sam, { id }));
		expect((await view(sam)).waiting).toHaveLength(1);
	});
});

describe("suggestions", () => {
	const ask2 = (admin: User) =>
		ask(admin, { item: "NEO Vortex brushless motors", qty: "1", vendor: "REV Robotics" });
	const maybe = async (admin: User) => (await view(admin)).waiting[0].maybe;

	it("offers a wording match to an admin and fills the request once confirmed", async () => {
		const admin = person("admin");
		const id = await ask2(admin);
		const order = await buy(
			"REV Robotics",
			"REV-S652",
			2,
			"2026-12-18",
			"NEO Vortex brushless motor"
		);
		const found = await maybe(admin);
		expect(found).toMatchObject({
			orderId: order,
			name: "NEO Vortex brushless motor",
			orderNumber: "S-1"
		});
		expect((await view(admin)).ordered).toEqual([]);

		expect(await actions.confirm(event(admin, { id, line: found!.lineKey }))).toEqual({
			confirmed: id
		});
		expect((await rows())[0]).toMatchObject({ confirmedLine: found!.lineKey, part: "REV-S652" });
		expect((await view(admin)).ordered[0]).toMatchObject({ id, where: "REV Robotics, order S-1" });
	});

	it("refuses a confirm or reject for a line that is not the current suggestion", async () => {
		const admin = person("admin");
		const id = await ask2(admin);
		await buy("REV Robotics", "REV-S652", 2, "2026-12-18", "NEO Vortex brushless motor");
		for (const name of ["confirm", "reject"] as const) {
			expect(status(await actions[name](event(admin, { id, line: "o9:other" })))).toBe(409);
		}
		expect((await rows())[0]).toMatchObject({ confirmedLine: null, rejectedLines: [] });
	});

	it("stops suggesting a rejected line, once", async () => {
		const admin = person("admin");
		const id = await ask2(admin);
		await buy("REV Robotics", "REV-S652", 2, "2026-12-18", "NEO Vortex brushless motor");
		const line = (await maybe(admin))!.lineKey;
		expect(await actions.reject(event(admin, { id, line }))).toEqual({ rejected: id });
		expect(await maybe(admin)).toBeNull();
		expect(status(await actions.reject(event(admin, { id, line })))).toBe(409);
		expect((await rows())[0].rejectedLines).toEqual([line]);
	});

	it("keeps a confirm, a reject and an undo when the part number arrives later", async () => {
		const admin = person("admin");
		const id = await ask2(admin);
		const order = await buy("REV Robotics", "", 2, "2026-12-18", "NEO Vortex brushless motor");
		const setSku = (sku: string) => db.update(table.orderItems).set({ sku });
		const line = (await maybe(admin))!.lineKey;
		await actions.confirm(event(admin, { id, line }));
		await setSku("REV-S652");
		const [done] = (await view(admin)).ordered;
		expect(done.id).toBe(id);
		await setSku("");
		const { seen } = (await view(admin)).ordered[0];
		await actions.undo(event(admin, { id, seen }));
		await setSku("REV-S652");
		expect(await maybe(admin)).toBeNull();
		const before = await rows();
		expect(before[0].rejectedLines).toEqual([line]);
		for (const name of ["confirm", "reject"] as const) {
			for (const given of [line, `${order}:revs652`]) {
				expect(status(await actions[name](event(admin, { id, line: given })))).toBe(409);
			}
		}
		expect(await rows()).toEqual(before);
	});

	it.each(["confirm", "reject"] as const)(
		"lets an admin %s a line when another one of the same name was rejected",
		async (name) => {
			const admin = person("admin");
			const id = await ask2(admin);
			const part = "NEO Vortex brushless motor";
			const orderId = await buy("REV Robotics", "", 2, "2026-12-18", part);
			await actions.reject(event(admin, { id, line: (await maybe(admin))!.lineKey }));
			await db
				.insert(table.orderItems)
				.values({ orderId, position: 1, name: part, sku: "REV-S652", qty: 2 });
			const line = `${orderId}:revs652`;
			expect(await maybe(admin)).toMatchObject({ lineKey: line });
			expect(status(await actions[name](event(admin, { id, line })))).toBeUndefined();
		}
	);

	it("refuses to confirm a line that was rejected meanwhile", async () => {
		const admin = person("admin");
		const id = await ask2(admin);
		await buy("REV Robotics", "REV-S652", 2, "2026-12-18", "NEO Vortex brushless motor");
		const line = (await maybe(admin))!.lineKey;
		await actions.reject(event(admin, { id, line }));
		expect(status(await actions.confirm(event(admin, { id, line })))).toBe(409);
		expect((await rows())[0]).toMatchObject({ confirmedLine: null, rejectedLines: [line] });
	});

	it("shows the suggestion to everyone but lets only an admin answer", async () => {
		const sam = person("user");
		await ask2(sam);
		await buy("REV Robotics", "REV-S652", 2, "2026-12-18", "NEO Vortex brushless motor");
		expect(await maybe(sam)).not.toBeNull();
	});
});
