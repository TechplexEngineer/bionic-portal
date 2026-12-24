import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { blankDraft, toDraft, type Draft } from "$lib/orders/review";
import type { EmailStatus, Reading } from "$lib/orders/types";
import { applyReadings } from "./apply";
import {
	findAttachment,
	keepAsIs,
	loadEmail,
	loadEmails,
	saveReview,
	updateFromEmail,
	type ReviewResult
} from "./review";
import { parseReadings, parseShown } from "./reviewForm";
import { createTestDb } from "./testDb";

let db: DbInstance;
beforeEach(() => {
	db = createTestDb();
});

const item = (name: string, qty: number | null, unitCents: number | null = 1000, flag = "") => ({
	name,
	sku: "",
	qty,
	unitCents,
	flag
});
const reading = (over: Partial<Reading> = {}): Reading => ({
	type: "order",
	vendor: "AndyMark",
	orderNumber: "S-1",
	orderDate: "2026-12-01",
	items: [item("Timing belt", 2)],
	shippingCents: 0,
	taxCents: 0,
	discountCents: null,
	totalCents: 2000,
	parcels: [],
	delivered: false,
	...over
});
const NONE = reading({
	type: "none",
	vendor: "",
	orderNumber: "",
	orderDate: null,
	items: [],
	shippingCents: null,
	taxCents: null,
	totalCents: null
});
const shorted = reading({ items: [item("Timing belt", 1)], totalCents: 1000 });

/** With D1's `batch`: all the statements at once, or none of them. */
const atomic = (given: DbInstance): DbInstance => {
	const { $client } = given as unknown as { $client: { exec: (sql: string) => void } };
	const batch = async (statements: { run: () => unknown }[]) => {
		$client.exec("BEGIN");
		try {
			for (const statement of statements) statement.run();
			$client.exec("COMMIT");
		} catch (error) {
			$client.exec("ROLLBACK");
			throw error;
		}
	};
	return new Proxy(given, {
		get(target, prop) {
			if (prop === "batch") return batch;
			const value = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		}
	});
};

let n = 0;
async function addEmail(
	status: EmailStatus,
	readings: Reading[],
	over: Partial<typeof table.orderEmails.$inferInsert> = {}
) {
	const id = `e${++n}`;
	const at = new Date(Date.UTC(2026, 11, 1, 12, n));
	await db.insert(table.orderEmails).values({
		id,
		gmailId: `g-${id}`,
		fromAddress: "orders@andymark.example",
		subject: `Mail ${id}`,
		receivedAt: at,
		bodyText: "Hello",
		status,
		readings,
		createdAt: at,
		...over
	});
	return id;
}
/** An email the sync read and applied. */
async function addRead(readings: Reading[]) {
	const id = await addEmail("New", []);
	await applyReadings(db, { id, fromAddress: "orders@andymark.example" }, readings, "fill");
	await db
		.update(table.orderEmails)
		.set({ status: "Read", readings, result: "As it was read" })
		.where(eq(table.orderEmails.id, id));
	return id;
}
const email = async (id: string) =>
	(await db.select().from(table.orderEmails).where(eq(table.orderEmails.id, id)))[0];
const allOrders = () => db.select().from(table.orders);
const items = async () =>
	(await db.select().from(table.orderItems)).map((i) => [i.name, i.qty, i.unitCents]);
const links = () => db.select().from(table.orderEmailLinks);
const ask = <T extends object>(emailId: string, over = {} as T) => ({
	emailId,
	version: 1,
	admin: "Jordan Lee",
	...over
});
const shownOf = (done: ReviewResult) =>
	("conflicts" in done && done.conflicts ? done.conflicts : []).map(({ orderId, version }) => ({
		orderId,
		version
	}));

describe("saveReview", () => {
	it("makes the order of a doubtful email and records who saved it", async () => {
		const id = await addEmail("Needs review", [
			reading({ items: [item("Timing belt", 1, 1000, "Not clear.")] })
		]);
		expect(await saveReview(db, ask(id, { readings: [reading()] }))).toEqual({
			ok: true,
			status: "Corrected",
			result: "New order S-1: 1 item, $20.00"
		});
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
		const [order] = await allOrders();
		expect(await email(id)).toMatchObject({
			status: "Corrected",
			reason: "",
			reviewedBy: "Jordan Lee",
			version: 2,
			claimedAt: null,
			vendorId: order.vendorId,
			readings: [reading()]
		});
	});

	it("replaces the values of an order this email made", async () => {
		const id = await addRead([reading()]);
		expect(await saveReview(db, ask(id, { readings: [shorted] }))).toMatchObject({
			status: "Corrected"
		});
		expect(await items()).toEqual([["Timing belt", 1, 1000]]);
		expect((await allOrders()).map((o) => o.totalCents)).toEqual([1000]);
	});

	it("leaves a finished email alone when nothing was changed", async () => {
		const id = await addRead([reading()]);
		const before = await email(id);
		expect(await saveReview(db, ask(id, { readings: [reading()] }))).toEqual({
			ok: true,
			status: "Read",
			result: "As it was read"
		});
		expect(await email(id)).toEqual(before);
	});

	it("takes an email that is not about an order off its order", async () => {
		const id = await addRead([reading()]);
		expect(await saveReview(db, ask(id, { readings: [NONE] }))).toEqual({
			ok: true,
			status: "Not an order",
			result: "Nothing saved"
		});
		expect(await allOrders()).toEqual([]);
	});

	it("makes two orders from one email", async () => {
		const id = await addEmail("Couldn’t read", []);
		const readings = [reading(), reading({ orderNumber: "S-2" })];
		expect(await saveReview(db, ask(id, { readings }))).toMatchObject({
			result: "2 orders: S-1, S-2"
		});
		expect((await allOrders()).map((o) => o.orderNumber).sort()).toEqual(["S-1", "S-2"]);
		expect(await links()).toHaveLength(2);
	});

	it("shows an unseen order's differences, then goes ahead once they are agreed to", async () => {
		await addRead([reading()]);
		const id = await addEmail("Couldn’t read", []);
		const before = await email(id);
		const first = await saveReview(db, ask(id, { readings: [shorted] }));
		expect(first).toMatchObject({
			ok: false,
			status: 409,
			conflicts: [
				{
					orderNumber: "S-1",
					changes: [
						{ field: "Quantity of Timing belt", now: "2", next: "1" },
						{ field: "Receipt total", now: "$20.00", next: "$10.00" }
					]
				}
			]
		});
		expect(await email(id)).toEqual(before);
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);

		const confirmed = shownOf(first);
		// The order moved in between, so it is asked again.
		await db.update(table.orders).set({ version: 40 });
		const again = await saveReview(db, ask(id, { readings: [shorted], confirmed }));
		expect(shownOf(again)).toMatchObject([{ version: 40 }]);

		expect(
			await saveReview(db, ask(id, { readings: [shorted], confirmed: shownOf(again) }))
		).toMatchObject({ ok: true, status: "Corrected" });
		expect(await items()).toEqual([["Timing belt", 1, 1000]]);
	});

	it("asks before undoing what another admin corrected since on this email's own order", async () => {
		const id = await addRead([reading()]);
		await db.update(table.orderItems).set({ qty: 5 });
		const readings = [reading({ shippingCents: 500 })];
		const first = await saveReview(db, ask(id, { readings }));
		expect(first).toMatchObject({
			conflicts: [
				{ changes: [{ field: "Quantity of Timing belt", now: "5", next: "2" }, expect.anything()] }
			]
		});
		expect(await items()).toEqual([["Timing belt", 5, 1000]]);
		// Corrected once more while the admin was reading: the old agreement no longer counts.
		const [{ version }] = await allOrders();
		await db.update(table.orders).set({ version: version + 1 });
		const second = await saveReview(db, ask(id, { readings, confirmed: shownOf(first) }));
		expect(shownOf(second)).toMatchObject([{ version: version + 1 }]);
		expect(await items()).toEqual([["Timing belt", 5, 1000]]);
		expect(await saveReview(db, ask(id, { readings, confirmed: shownOf(second) }))).toMatchObject({
			ok: true
		});
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
	});

	it("asks before emptying an order from a receipt without items or prices", async () => {
		await addRead([reading()]);
		const bare = reading({ items: [] });
		const id = await addEmail("Needs review", [bare]);
		expect(await saveReview(db, ask(id, { readings: [bare] }))).toMatchObject({
			conflicts: [{ changes: [{ field: "Timing belt", now: "2", next: "Not in this email" }] }]
		});
		const free = reading({ items: [item("Timing belt", 2, null)] });
		expect(await saveReview(db, ask(id, { readings: [free] }))).toMatchObject({
			conflicts: [{ changes: [{ field: "Price of Timing belt", next: "Not in this email" }] }]
		});
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
	});

	it("refuses a stale version, a missing email and one that is being read", async () => {
		const id = await addEmail("Needs review", [reading()]);
		const stale = {
			ok: false,
			status: 409,
			message: "Someone else just changed this email. Reload to see it."
		};
		expect(await saveReview(db, ask(id, { version: 2, readings: [reading()] }))).toEqual(stale);
		expect(await updateFromEmail(db, ask(id, { version: 2 }))).toEqual(stale);
		expect(await keepAsIs(db, ask(id, { version: 2 }))).toEqual(stale);
		expect(await saveReview(db, ask("gone", { readings: [reading()] }))).toMatchObject({
			status: 404
		});

		const reading1 = await addEmail("New", [], { claimedAt: new Date() });
		expect(await saveReview(db, ask(reading1, { readings: [reading()] }))).toMatchObject({
			status: 409,
			message: expect.stringContaining("reading this email right now")
		});
		expect(await allOrders()).toEqual([]);

		// A reading that never finished does not block an admin for ever.
		await db
			.update(table.orderEmails)
			.set({ claimedAt: new Date(Date.now() - 11 * 60_000) })
			.where(eq(table.orderEmails.id, reading1));
		expect(await saveReview(db, ask(reading1, { readings: [reading()] }))).toMatchObject({
			ok: true
		});
	});

	it("says so when another admin is saving the same email", async () => {
		const id = await addEmail("Needs review", [reading()], { claimedAt: new Date() });
		expect(await saveReview(db, ask(id, { readings: [reading()] }))).toEqual({
			ok: false,
			status: 409,
			message: "This email is being saved right now. Try again in a moment."
		});
	});

	it("compares the order of an email also when its number is corrected", async () => {
		const id = await addRead([reading()]);
		await db.update(table.orderItems).set({ qty: 5 });
		const readings = [reading({ orderNumber: "S-9" })];
		const first = await saveReview(db, ask(id, { readings }));
		expect(first).toMatchObject({
			conflicts: [{ changes: [{ field: "Quantity of Timing belt", now: "5", next: "2" }] }]
		});
		expect(await saveReview(db, ask(id, { readings, confirmed: shownOf(first) }))).toMatchObject({
			ok: true
		});
		expect((await allOrders()).map((o) => o.orderNumber)).toEqual(["S-9"]);
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
	});

	it("doesn't compare a corrected number when other emails hold on to the old order", async () => {
		await addRead([reading()]);
		const id = await addRead([reading()]);
		await db.update(table.orderItems).set({ qty: 5 });
		const readings = [reading({ orderNumber: "S-9" })];
		expect(await saveReview(db, ask(id, { readings }))).toMatchObject({ ok: true });
		expect(await allOrders()).toHaveLength(2);
	});

	it("lets only one of two admins through", async () => {
		const id = await addEmail("Needs review", [reading({ totalCents: 1 })]);
		const done = await Promise.all([
			saveReview(db, ask(id, { readings: [reading()] })),
			saveReview(db, ask(id, { readings: [shorted] }))
		]);
		expect(done.map((d) => d.ok).sort()).toEqual([false, true]);
		expect(await allOrders()).toHaveLength(1);
		expect((await email(id)).version).toBe(2);
	});

	it("lets only one of two admins change an order through different emails", async () => {
		const one = await addRead([reading()]);
		const two = await addRead([reading()]);
		const all = atomic(db);
		const five = reading({ items: [item("Timing belt", 5)], totalCents: 5000 });
		const given = { [one]: shorted, [two]: five };
		const done = await Promise.all(
			[one, two].map((id) => saveReview(all, ask(id, { readings: [given[id]] })))
		);
		expect(done.map((d) => d.ok).sort()).toEqual([false, true]);
		const [won, lost] = done[0].ok ? [one, two] : [two, one];
		const wonItem = given[won].items[0];
		expect(await items()).toEqual([["Timing belt", wonItem.qty, 1000]]);
		const asked = done.find((d) => !d.ok)!;
		expect(asked).toMatchObject({
			status: 409,
			conflicts: [
				{
					changes: [
						{
							field: "Quantity of Timing belt",
							now: String(wonItem.qty),
							next: String(given[lost].items[0].qty)
						},
						expect.anything()
					]
				}
			]
		});
		expect(await email(lost)).toMatchObject({ status: "Read", claimedAt: null, version: 1 });
		expect(
			await saveReview(all, ask(lost, { readings: [given[lost]], confirmed: shownOf(asked) }))
		).toMatchObject({ ok: true });
		expect(await items()).toEqual([["Timing belt", given[lost].items[0].qty, 1000]]);
	});

	it("asks about every order again when one of them moved", async () => {
		const other = reading({ orderNumber: "S-2" });
		await addRead([reading()]);
		await addRead([other]);
		const id = await addEmail("Needs review", []);
		const readings = [shorted, { ...shorted, orderNumber: "S-2" }];
		const first = await saveReview(db, ask(id, { readings }));
		expect(shownOf(first)).toHaveLength(2);
		await db.update(table.orders).set({ version: 9 }).where(eq(table.orders.orderNumber, "S-2"));
		const second = await saveReview(db, ask(id, { readings, confirmed: shownOf(first) }));
		expect(shownOf(second)).toHaveLength(2);
		expect(await saveReview(db, ask(id, { readings, confirmed: shownOf(second) }))).toMatchObject({
			ok: true
		});
	});

	it("lets the latest decision win when another email leaves the order", async () => {
		const qty = (n: number) => reading({ items: [item("Timing belt", n)], totalCents: n * 1000 });
		const later = () => new Promise((done) => setTimeout(done, 5));
		// C, the newest, is in the way of an order that should go by what a person chose last.
		const a = await addRead([qty(2)]);
		const c = await addRead([qty(2)]);
		await saveReview(db, ask(a, { readings: [qty(3)] }));
		await later();
		const b = await addEmail("Needs review", [qty(5)]);
		const asked = await updateFromEmail(db, ask(b));
		expect(await updateFromEmail(db, ask(b, { confirmed: shownOf(asked) }))).toMatchObject({
			ok: true
		});
		expect((await email(b)).reviewedAt).toBeInstanceOf(Date);
		await later();
		const kept = await addEmail("Needs review", [qty(7)]);
		expect(await keepAsIs(db, ask(kept))).toMatchObject({ ok: true });
		await addRead([qty(5)]);
		expect(await saveReview(db, ask(c, { readings: [NONE] }))).toMatchObject({ ok: true });
		expect(await items()).toEqual([["Timing belt", 5, 1000]]);

		await later();
		const { version } = await email(a);
		const again = { ...ask(a, { readings: [qty(4)] }), version };
		const shown = await saveReview(db, again);
		if (!shown.ok) await saveReview(db, { ...again, confirmed: shownOf(shown) });
		await saveReview(db, { ...ask(b, { readings: [NONE] }), version: 2 });
		expect(await items()).toEqual([["Timing belt", 4, 1000]]);
	});

	it("doesn't count an email as a decision when the order it was used for was kept", async () => {
		const qty = (n: number) => reading({ items: [item("Timing belt", n)], totalCents: n * 1000 });
		const kept = await addRead([qty(2)]);
		const a = await addRead([qty(2)]);
		const c = await addRead([qty(2)]);
		await saveReview(db, ask(a, { readings: [qty(3)] }));
		await new Promise((done) => setTimeout(done, 5));
		await db
			.update(table.orderEmails)
			.set({ status: "Needs review" })
			.where(eq(table.orderEmails.id, kept));
		expect(await keepAsIs(db, ask(kept))).toMatchObject({ ok: true });
		await saveReview(db, ask(c, { readings: [NONE] }));
		expect(await items()).toEqual([["Timing belt", 3, 1000]]);
		expect((await links()).find((l) => l.emailId === kept)).toMatchObject({
			did: "Created the order with 1 item, kept the order as it was",
			applied: true
		});
	});

	it("does not mark the email as done when applying fails", async () => {
		const id = await addEmail("Needs review", [reading({ totalCents: 1 })]);
		const before = await email(id);
		const sqlite = (db as unknown as { $client: { exec(sql: string): void } }).$client;
		sqlite.exec(
			"CREATE TRIGGER broken BEFORE INSERT ON orders BEGIN SELECT RAISE(ABORT, 'down'); END"
		);
		await expect(saveReview(db, ask(id, { readings: [reading()] }))).rejects.toThrow();
		expect(await email(id)).toEqual(before);
		sqlite.exec("DROP TRIGGER broken");
		expect(await saveReview(db, ask(id, { readings: [reading()] }))).toMatchObject({ ok: true });
	});

	it("wants to know the order of a shipping update", async () => {
		const id = await addEmail("Needs review", []);
		const parcels = [{ carrier: "UPS", trackingNumber: "1Z999" }];
		const lost = { ...NONE, type: "shipping" as const, parcels };
		expect(await saveReview(db, ask(id, { readings: [lost] }))).toMatchObject({ status: 400 });
		expect((await email(id)).claimedAt).toBeNull();
		await addRead([reading()]);
		const found = { ...lost, vendor: "AndyMark", orderNumber: "s1" };
		expect(await saveReview(db, ask(id, { readings: [found] }))).toMatchObject({ ok: true });
		expect((await allOrders()).map((o) => o.status)).toEqual(["Shipped"]);
	});

	it("never takes the team's own address as a vendor's", async () => {
		await db.insert(table.kvStore).values({
			key: "orders:gmail",
			value: JSON.stringify({ sealedRefreshToken: "x", email: "orders@team.example" })
		});
		const id = await addEmail("Couldn’t read", [], { fromAddress: "mentor@team.example" });
		await saveReview(db, ask(id, { readings: [reading()] }));
		const [vendor] = await db.select().from(table.orderVendors);
		expect(vendor.emailSources).toBe("");
	});
});

describe("a disagreeing email", () => {
	const setUp = async () => {
		await addRead([reading()]);
		return addEmail("Needs review", [shorted], { reason: "Old words", result: "Old result" });
	};

	it("is compared with the order as it is now", async () => {
		const id = await setUp();
		expect(await loadEmail(db, id)).toMatchObject({
			reason: expect.stringContaining("disagrees with what we already have for order S-1"),
			conflicts: [{ orderNumber: "S-1", changes: [{ now: "2", next: "1" }, expect.anything()] }]
		});
		await db.update(table.orderItems).set({ qty: 1 });
		await db.update(table.orders).set({ totalCents: 1000 });
		expect(await loadEmail(db, id)).toMatchObject({
			reason: "This email can be used now. Save it to finish.",
			conflicts: []
		});
	});

	it("updates the order once its differences were shown", async () => {
		const id = await setUp();
		const first = await updateFromEmail(db, ask(id));
		expect(shownOf(first)).toHaveLength(1);
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
		expect(await updateFromEmail(db, ask(id, { confirmed: shownOf(first) }))).toEqual({
			ok: true,
			status: "Reviewed",
			result: "Order S-1: updated from this email"
		});
		expect(await items()).toEqual([["Timing belt", 1, 1000]]);
		expect(await email(id)).toMatchObject({ status: "Reviewed", reviewedBy: "Jordan Lee" });
	});

	it("leaves the order alone when told to, and records that", async () => {
		const id = await setUp();
		expect(await keepAsIs(db, ask(id))).toEqual({
			ok: true,
			status: "Reviewed",
			result: "Order S-1: kept as it was"
		});
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
		expect(await links()).toContainEqual(
			expect.objectContaining({ emailId: id, did: "Kept the order as it was", applied: false })
		);
		expect(await email(id)).toMatchObject({
			status: "Reviewed",
			reviewedBy: "Jordan Lee",
			version: 2
		});
	});

	it("still makes the other order of an email when one is kept", async () => {
		await addRead([reading()]);
		const other = reading({ orderNumber: "S-2" });
		const id = await addEmail("Needs review", [shorted, other]);
		expect(await keepAsIs(db, ask(id))).toMatchObject({
			result: "Order S-1: kept as it was. New order S-2: 1 item, $20.00"
		});
		const unclear = await addEmail("Needs review", [
			shorted,
			reading({ orderNumber: "S-3", totalCents: 5 })
		]);
		expect(await keepAsIs(db, ask(unclear))).toMatchObject({ ok: false, status: 409 });
		expect(await allOrders()).toHaveLength(2);
		expect((await email(unclear)).status).toBe("Needs review");
	});

	it("keeps only the order in conflict and uses the others, filling their blanks", async () => {
		await addRead([reading()]);
		await addRead([reading({ orderNumber: "S-2", taxCents: null })]);
		const id = await addEmail("Needs review", [
			shorted,
			reading({ orderNumber: "S-2" }),
			reading({ orderNumber: "S-3" })
		]);
		expect(await keepAsIs(db, ask(id))).toEqual({
			ok: true,
			status: "Reviewed",
			result: "Order S-1: kept as it was. 2 orders: S-2, S-3"
		});
		expect((await allOrders()).map((o) => [o.orderNumber, o.taxCents, o.totalCents])).toEqual([
			["S-1", 0, 2000],
			["S-2", 0, 2000],
			["S-3", 0, 2000]
		]);
		const mine = (await links()).filter((l) => l.emailId === id);
		expect(mine.map((l) => l.applied).sort()).toEqual([false, true, true]);
	});

	it("names the email's other orders, and is refused while one of those is unclear", async () => {
		await addRead([reading()]);
		for (const unclear of [
			{ totalCents: 5 },
			{ items: [item("Timing belt", 2, 1000, "Not clear.")] },
			{ items: [item("Timing belt", null)] }
		]) {
			const id = await addEmail("Needs review", [
				shorted,
				reading({ orderNumber: "#S-2", ...unclear })
			]);
			const { conflicts, others } = (await loadEmail(db, id))!;
			expect(conflicts.map((c) => c.orderNumber)).toEqual(["S-1"]);
			expect(others).toEqual(["order S-2"]);
			const done = await updateFromEmail(
				db,
				ask(id, { confirmed: shownOf({ conflicts } as never) })
			);
			expect(done).toMatchObject({ ok: false, message: expect.stringContaining("Edit by hand") });
			expect(await allOrders()).toHaveLength(1);
			expect(await items()).toEqual([["Timing belt", 2, 1000]]);
		}
		const id = await addEmail("Needs review", [shorted, reading({ orderNumber: "S-2" })]);
		const { conflicts } = (await loadEmail(db, id))!;
		expect(
			await updateFromEmail(db, ask(id, { confirmed: shownOf({ conflicts } as never) }))
		).toMatchObject({ ok: true });
		expect(await allOrders()).toHaveLength(2);
	});

	it("is refused while another order names a different vendor than the sender", async () => {
		await addRead([reading()]);
		const other = (vendor: string) => reading({ orderNumber: "S-2", vendor });
		const held = await addEmail("Needs review", [shorted, other("Thrifty Bot")]);
		const confirmed = shownOf({ conflicts: (await loadEmail(db, held))!.conflicts } as never);
		for (const done of [
			await updateFromEmail(db, ask(held, { confirmed })),
			await keepAsIs(db, ask(held))
		]) {
			expect(done).toMatchObject({ ok: false, message: expect.stringContaining("Edit by hand") });
		}
		expect(await allOrders()).toHaveLength(1);

		const variant = await addEmail("Needs review", [shorted, other("AndyMark.com")]);
		expect(await keepAsIs(db, ask(variant))).toMatchObject({ ok: true });
		expect((await allOrders()).map((o) => o.orderKey)).toEqual(["andymark/s1", "andymark/s2"]);
		expect((await email(variant)).readings.map((x) => x.vendor)).toEqual(["AndyMark", "AndyMark"]);
	});

	it("is not used as it is while a quantity is missing", async () => {
		await addRead([reading()]);
		const id = await addEmail("Needs review", [reading({ items: [item("Timing belt", null)] })]);
		expect(await updateFromEmail(db, ask(id))).toMatchObject({ status: 400 });
		expect(await items()).toEqual([["Timing belt", 2, 1000]]);
	});
});

describe("loading", () => {
	it("keeps saying that the PDF couldn't be read", async () => {
		const note =
			"The attached PDF couldn’t be read, so these details come from the email’s text alone. Check them against the PDF.";
		const reasonOf = async (readings: Reading[], reason: string) =>
			(await loadEmail(db, await addEmail("Needs review", readings, { reason })))!.reason;
		expect(await reasonOf([reading()], note)).toBe(note);
		const off = [reading({ totalCents: 5 })];
		const doubt = await reasonOf(off, "Old words.");
		expect(doubt).toMatch(/don’t add up/);
		expect(await reasonOf(off, `Old words. ${note}`)).toBe(`${doubt} ${note}`);
		expect(await reasonOf([reading()], `Old words. ${note}`)).toBe(note);
	});

	it("groups emails and lists the latest 100 finished ones", async () => {
		const review = await addEmail("Needs review", []);
		const scan = await addEmail("Couldn’t read", []);
		const unread = await addEmail("New", []);
		for (let i = 0; i < 101; i++) await addEmail("Read", []);
		const list = await loadEmails(db);
		expect(list.toReview.map((e) => e.id)).toEqual([scan, review]);
		expect(list.unread.map((e) => e.id)).toEqual([unread]);
		expect(list.done).toHaveLength(100);
		expect(list.done[0].id).toBe(`e${n}`);
		expect(list.hasOlder).toBe(true);
		const all = await loadEmails(db, { older: true });
		expect([all.done.length, all.hasOlder]).toEqual([101, false]);
	});

	it("lists one vendor's emails, also those known only by their sender or reading", async () => {
		await db.insert(table.orderVendors).values(
			["AndyMark", "REV"].map((name) => ({
				id: name,
				name,
				nameKey: name.toLowerCase(),
				emailSources: `${name.toLowerCase()}.com`,
				createdAt: new Date()
			}))
		);
		const add = async (
			status: EmailStatus,
			fromAddress: string,
			vendorId: string | null,
			read = NONE
		) => {
			const id = await addEmail(status, [read]);
			await db
				.update(table.orderEmails)
				.set({ fromAddress, vendorId })
				.where(eq(table.orderEmails.id, id));
			return id;
		};
		const stored = await add("Read", "shop@example.com", "AndyMark");
		const bySender = await add("New", "Sales <a@andymark.com>", null);
		const byReading = await add("Needs review", "shop@example.com", null, reading());
		await add("Read", "a@andymark.com", "REV");
		await add("New", "a@rev.com", null);
		await add("Read", "shop@example.com", null);
		const list = await loadEmails(db, { vendorId: "AndyMark" });
		expect(list.done.map((e) => e.id)).toEqual([stored]);
		expect(list.unread.map((e) => e.id)).toEqual([bySender]);
		expect(list.toReview.map((e) => e.id)).toEqual([byReading]);
		expect(list.hasOlder).toBe(false);
	});

	it("finds linked and waiting emails about the same order, and no others", async () => {
		const first = await addRead([reading()]);
		const waiting = await addEmail("Needs review", [{ ...shorted, orderNumber: "#s1" }]);
		await addRead([reading({ orderNumber: "S-2" })]);
		expect((await loadEmail(db, first))!.related).toMatchObject({
			title: "Other emails about order S-1",
			emails: [{ id: waiting }]
		});
		expect((await loadEmail(db, waiting))!.related.emails).toMatchObject([{ id: first }]);
		expect(await loadEmail(db, "gone")).toBeNull();
	});

	it("finds an attachment only through its own email", async () => {
		const [one, two] = [await addEmail("Read", []), await addEmail("Read", [])];
		await db.insert(table.orderEmailAttachments).values({
			id: "a",
			emailId: one,
			filename: "r.pdf",
			contentType: "application/pdf",
			size: 1,
			r2Key: "k"
		});
		expect(await findAttachment(db, one, "a")).toMatchObject({ r2Key: "k" });
		expect(await findAttachment(db, two, "a")).toBeNull();
	});
});

describe("the posted form", () => {
	const post = (drafts: unknown) => {
		const form = new FormData();
		form.set("readings", JSON.stringify(drafts));
		return parseReadings(form);
	};
	const draft = (over: Partial<Draft> = {}) => ({ ...toDraft(reading()), ...over });
	const row = (over = {}) => ({ name: "x", sku: "", qty: "1", each: "", flag: "", ...over });

	it("reads what was typed, without blank rows and hidden fields", () => {
		expect(post([draft()])).toEqual({ readings: [reading({ poNumber: null })] });
		const items = [row({ each: "$0.1234", qty: " 9999 " }), row({ name: "" })];
		expect(post([draft({ items, discount: "-5.00", orderDate: "" })])).toMatchObject({
			readings: [{ items: [{ qty: 9999, unitCents: 12.34 }], discountCents: 500, orderDate: null }]
		});
		expect(post([draft({ type: "shipping", items: [row({ qty: "?" })] })])).toMatchObject({
			readings: [{ type: "shipping", items: [], totalCents: null }]
		});
		expect(post([draft({ type: "none" }), draft()])).toEqual({
			readings: [reading({ poNumber: null })]
		});
		// A page opened before the PO number was added doesn't send it.
		const old = { ...draft(), poNumber: undefined };
		expect(post([old])).toEqual({ readings: [reading({ poNumber: null })] });
		const shipment = draft({
			vendor: "McMaster-Carr",
			orderNumber: "7146841-01",
			poNumber: "0127JSMITH"
		});
		expect(post([shipment])).toMatchObject({
			readings: [{ orderNumber: "7146841", poNumber: "0127JSMITH" }]
		});
	});

	it.each([
		["no quantity", { items: [row({ qty: "" })] }, /^Item 1: .*whole number from 1 to 9999/],
		["zero", { items: [row(), row({ qty: "0" })] }, /^Item 2: /],
		["too many", { items: [row({ qty: "10000" })] }, /^Item 1: /],
		["a part quantity", { items: [row({ qty: "1.5" })] }, /^Item 1: /],
		["no name", { items: [row({ name: "", each: "5" })] }, /^Item 1: Enter its name/],
		["a wrong price", { items: [row({ each: "five" })] }, /^Item 1: The price/],
		["fractions of a cent", { total: "1.005" }, /^The receipt total must be/],
		["a huge amount", { tax: "99999999" }, /^Tax must be/],
		["a date that does not exist", { orderDate: "2026-02-30" }, /date isn’t a real date/],
		["a long vendor", { vendor: "v".repeat(101) }, /at most 100/],
		["a carrier only", { parcels: [{ carrier: "UPS", trackingNumber: "" }] }, /^Parcel 1: /],
		["nothing at all", blankDraft(), /Enter the items/]
	])("refuses %s", (_, over, problem) => {
		expect(post([draft(over)]).problem).toMatch(problem);
	});

	it("says which order a problem is in, and refuses other shapes", () => {
		expect(post([draft(), draft({ tax: "x" })]).problem).toBe(
			"Order 2, tax must be an amount like 14.50."
		);
		for (const bad of [[], {}, null, [{ ...draft(), type: "other" }]]) {
			expect(post(bad).problem).toBeTruthy();
		}
		const form = new FormData();
		expect(parseShown(form)).toBeNull();
		form.set("version", "3");
		expect(parseShown(form)).toEqual({ version: 3, confirmed: [] });
		form.set("confirmed", '[{"orderId":"o"}]');
		expect(parseShown(form)).toBeNull();
	});
});
