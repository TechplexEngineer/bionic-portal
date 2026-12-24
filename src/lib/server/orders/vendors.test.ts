import { beforeEach, describe, expect, it } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import type { Reading } from "$lib/orders/types";
import { createTestDb } from "./testDb";
import { loadVendors, removeVendor, saveVendor, savedNotice, tryInstructions } from "./vendors";

const NOW = new Date("2026-12-18T15:00:00Z");
let db: DbInstance;

const reading = (over: Partial<Reading> = {}): Reading => ({
	type: "order",
	vendor: "AndyMark",
	orderNumber: "S-1018",
	orderDate: "2026-12-18",
	items: [{ name: "Bearing", sku: "", qty: 1, unitCents: 1000, flag: "" }],
	shippingCents: 0,
	taxCents: 0,
	discountCents: 0,
	totalCents: 1000,
	parcels: [],
	delivered: false,
	...over
});

const email = (
	id: string,
	status: string,
	over: Partial<typeof table.orderEmails.$inferInsert> = {}
) =>
	db.insert(table.orderEmails).values({
		id,
		gmailId: id,
		fromAddress: "a@andymark.com",
		subject: `Mail ${id}`,
		receivedAt: new Date(NOW.getTime() - Number(id.replace(/\D/g, "") || 0) * 1000),
		bodyText: "body",
		status,
		vendorId: "am",
		attempts: 3,
		version: 1,
		createdAt: NOW,
		...over
	});

beforeEach(async () => {
	db = createTestDb();
	await db.insert(table.orderVendors).values([
		{
			id: "am",
			name: "AndyMark",
			nameKey: "andymark",
			emailSources: "andymark.com",
			createdAt: NOW
		},
		{ id: "rev", name: "REV", nameKey: "rev", emailSources: "rev.com", createdAt: NOW }
	]);
});

const save = (over: object = {}) =>
	saveVendor(
		db,
		{
			id: "am",
			emailSources: "andymark.com",
			instructions: "Use Qty.",
			senderDecides: false,
			by: "Alex Chen",
			...over
		},
		NOW
	);

describe("saveVendor", () => {
	it("stores the text, the sources and who changed it", async () => {
		const r = await save({ emailSources: "AndyMark.com, orders@andymark.net" });
		expect(r).toMatchObject({ ok: true, emailSources: "andymark.com, orders@andymark.net" });
		const [v] = await loadVendors(db);
		expect(v).toMatchObject({ instructions: "Use Qty.", changedBy: "Alex Chen", changedAt: NOW });
	});

	it("stores whether the sender decides the vendor, off until someone turns it on", async () => {
		const decides = async () => (await loadVendors(db)).map((v) => v.senderDecides);
		expect(await decides()).toEqual([false, false]);
		await save({ senderDecides: true });
		expect(await decides()).toEqual([true, false]);
		await save({ senderDecides: false });
		expect(await decides()).toEqual([false, false]);
	});

	it("refuses a source another vendor uses, and bad sources, keeping the old values", async () => {
		expect(await save({ emailSources: "rev.com" })).toMatchObject({
			ok: false,
			message: "rev.com is already used by REV."
		});
		expect(await save({ emailSources: "not an address!" })).toMatchObject({
			ok: false,
			message: "Enter addresses or domains separated by commas."
		});
		expect(await save({ instructions: "x".repeat(2001) })).toMatchObject({ ok: false });
		const [v] = await loadVendors(db);
		expect(v).toMatchObject({ instructions: "", changedBy: null });
	});

	it("sends waiting emails back to New and leaves done, reviewed and claimed ones", async () => {
		await email("e1", "Needs review");
		await email("e2", "Couldn’t read");
		await email("e3", "Read");
		await email("e4", "Needs review", { reviewedBy: "Sam" });
		await email("e5", "Needs review", { vendorId: "rev" });
		await email("e6", "Needs review", { claimedAt: new Date(NOW.getTime() - 60_000) });
		const r = await save();
		expect(r).toMatchObject({ ok: true, waiting: 2 });
		const rows = await db.select().from(table.orderEmails);
		const by = Object.fromEntries(rows.map((e) => [e.id, [e.status, e.attempts, e.version]]));
		expect(by).toEqual({
			e1: ["New", 0, 2],
			e2: ["New", 0, 2],
			e3: ["Read", 3, 1],
			e4: ["Needs review", 3, 1],
			e5: ["Needs review", 3, 1],
			e6: ["Needs review", 3, 1]
		});
	});

	describe("waiting emails without a vendor yet", () => {
		const unknown = { vendorId: null, fromAddress: "coach@team.org" };
		beforeEach(async () => {
			await email("e1", "Couldn’t read", { vendorId: null, reason: "Old", result: "Old" });
			await email("e2", "Needs review", {
				...unknown,
				bodyText: "---------- Forwarded message ---------\nFrom: <x@andymark.com>"
			});
			await email("e3", "Needs review", {
				...unknown,
				readings: [reading({ vendor: "Andymark, Inc." })]
			});
			await email("e4", "Needs review", unknown);
			await email("e5", "Needs review", { vendorId: null, fromAddress: "x@rev.com" });
			// The sender counts more than the name that was read.
			await email("e6", "Needs review", {
				vendorId: null,
				fromAddress: "x@rev.com",
				readings: [reading()]
			});
		});

		it("are counted and sent back too, without the old reason and result", async () => {
			expect((await loadVendors(db)).map((v) => v.waiting)).toEqual([3, 2]);
			expect(await save()).toMatchObject({ ok: true, waiting: 3 });
			const rows = await db.select().from(table.orderEmails);
			const back = rows.filter((r) => r.status === "New");
			expect(back.map((r) => r.id).sort()).toEqual(["e1", "e2", "e3"]);
			for (const r of back) expect(r).toMatchObject({ attempts: 0, reason: "", result: "" });
		});

		it("are found by a source that was only just entered", async () => {
			expect(await save({ emailSources: "andymark.com, coach@team.org" })).toMatchObject({
				waiting: 4
			});
		});

		it("are tried too", async () => {
			const ai = { run: async () => answer({ items: [], total: "" }) };
			const out = await tryInstructions(
				{ db, env: { AI: ai }, now: () => NOW },
				{ id: "am", instructions: "" }
			);
			expect(out.map((r) => r.emailId)).toEqual(["e1", "e2", "e3"]);
		});
	});

	it("words the notice for one and for several", () => {
		expect(savedNotice("AndyMark", 0)).toBe(
			"Saved for AndyMark. New emails will be read this way."
		);
		expect(savedNotice("AndyMark", 1)).toContain("the 1 waiting for review");
		expect(savedNotice("AndyMark", 3)).toContain("the 3 waiting for review");
	});

	it("counts waiting emails per vendor", async () => {
		await email("e1", "Needs review");
		await email("e2", "Needs review", { reviewedBy: "Sam" });
		expect((await loadVendors(db)).map((v) => [v.id, v.waiting])).toEqual([
			["am", 1],
			["rev", 0]
		]);
	});
});

const answer = (o: object) => ({
	response: JSON.stringify({
		orders: [
			{ kind: "order", vendor: "AndyMark", order_number: "S-1018", order_date: "2026-12-18", ...o }
		]
	})
});

describe("tryInstructions", () => {
	const dump = async () =>
		JSON.stringify([
			await db.select().from(table.orderEmails),
			await db.select().from(table.orderVendors),
			await db.select().from(table.orderEmailAttachments),
			await db.select().from(table.orders)
		]);

	it("compares stored readings with the trial and writes nothing", async () => {
		await email("e1", "Read", { readings: [reading()] });
		await email("e2", "Read", { readings: [reading({ orderNumber: "S-1" })] });
		await db.insert(table.orderEmailAttachments).values({
			emailId: "e1",
			filename: "r.pdf",
			contentType: "application/pdf",
			size: 1,
			r2Key: "k",
			text: "PDF TEXT"
		});
		const prompts: string[] = [];
		const ai = {
			run: async (_m: string, input: { messages: { content: string }[] }) => {
				const text = input.messages.map((m) => m.content).join("\n");
				prompts.push(text);
				return text.includes("Mail e1")
					? answer({
							items: [{ name: "Bearing", quantity: "2", unit_price: "$10.00" }],
							total: "$15.00"
						})
					: answer({
							order_number: "S-1",
							items: [{ name: "Bearing", quantity: "1", unit_price: "$10.00" }],
							total: "$10.00"
						});
			}
		};
		const before = await dump();
		const out = await tryInstructions(
			{ db, env: { AI: ai }, now: () => NOW },
			{
				id: "am",
				instructions: "Qty column"
			}
		);
		expect(await dump()).toBe(before);
		expect(prompts[0]).toMatch(/Qty column/);
		const e1 = out.find((r) => r.emailId === "e1")!;
		expect(prompts.some((p) => p.includes("PDF TEXT"))).toBe(true);
		expect(e1).toMatchObject({ state: "changed", day: "Dec 18" });
		expect(e1.changes).toEqual([
			{ field: "Quantity of Bearing", before: "1", after: "2" },
			{ field: "Receipt total", before: "$10.00", after: "$15.00" },
			{ field: "Total check", before: "Adds up to $10.00", after: "Off by $5.00" }
		]);
		expect(out.find((r) => r.emailId === "e2")).toMatchObject({ state: "same", changes: [] });
	});

	it("shows an email the AI fails on as not read, and takes the 5 newest with text", async () => {
		for (let i = 1; i <= 7; i++) await email(`e${i}`, "Read", { readings: [reading()] });
		await email("e0", "Read", { bodyText: "" });
		const ai = {
			run: async (_m: string, input: { messages: { content: string }[] }) => {
				if (input.messages[1].content.includes("Mail e2")) throw new Error("network down");
				return answer({
					items: [{ name: "Bearing", quantity: "1", unit_price: "$10.00" }],
					total: "$10.00"
				});
			}
		};
		const out = await tryInstructions(
			{ db, env: { AI: ai }, now: () => NOW },
			{ id: "am", instructions: "" }
		);
		expect(out.map((r) => r.emailId)).toEqual(["e1", "e2", "e3", "e4", "e5"]);
		expect(out.map((r) => r.state)).toEqual(["same", "failed", "same", "same", "same"]);
	});

	it("stops at the AI usage limit", async () => {
		for (let i = 1; i <= 3; i++) await email(`e${i}`, "Read", { readings: [reading()] });
		let calls = 0;
		const ai = {
			run: async () => {
				calls++;
				throw new Error("429 quota exceeded");
			}
		};
		await expect(
			tryInstructions({ db, env: { AI: ai }, now: () => NOW }, { id: "am", instructions: "" })
		).rejects.toThrow("The AI has reached its usage limit. Try again later.");
		expect(calls).toBeLessThanOrEqual(2);
	});

	it("shows Not read before for an email with no stored readings", async () => {
		await email("e1", "New");
		const ai = {
			run: async () =>
				answer({
					items: [{ name: "Bearing", quantity: "1", unit_price: "$10.00" }],
					total: "$10.00"
				})
		};
		const [r] = await tryInstructions(
			{ db, env: { AI: ai }, now: () => NOW },
			{ id: "am", instructions: "" }
		);
		expect(r.state).toBe("changed");
		expect(r.changes).toEqual([
			{ field: "Order S-1018", before: "Not read before", after: "1 item, $10.00" }
		]);
	});

	it("returns nothing when the vendor has no emails to try", async () => {
		const ai = { run: async () => answer({}) };
		expect(await tryInstructions({ db, env: { AI: ai } }, { id: "am", instructions: "" })).toEqual(
			[]
		);
	});
});

describe("removeVendor", () => {
	const order = (id: string, vendorId: string, number: string | null) =>
		db.insert(table.orders).values({
			id,
			vendorId,
			orderNumber: number,
			orderKey: number ? `${vendorId === "am" ? "andymark" : "rev"}/${number.toLowerCase()}` : null,
			createdAt: NOW,
			updatedAt: NOW
		});
	const remove = (over: object = {}) =>
		removeVendor(db, { id: "am", into: "", by: "Alex", ...over }, NOW);
	const names = async () => (await loadVendors(db)).map((v) => v.name);
	const emails = () => db.select().from(table.orderEmails);

	it("counts each vendor's orders", async () => {
		await order("o1", "am", "1");
		expect((await loadVendors(db)).map((v) => v.orders)).toEqual([1, 0]);
	});

	it("deletes a vendor without orders and leaves its emails without a vendor", async () => {
		await email("e1", "Not an order");
		expect(await remove()).toMatchObject({ ok: true, name: "AndyMark", moved: 0, into: null });
		expect(await names()).toEqual(["REV"]);
		expect((await emails())[0]).toMatchObject({ vendorId: null, status: "Not an order" });
	});

	it("needs a vendor to move orders to", async () => {
		await order("o1", "am", "1");
		for (const into of ["", "am", "nope"]) {
			expect(await remove({ into })).toMatchObject({ ok: false, status: 400 });
		}
		expect(await names()).toEqual(["AndyMark", "REV"]);
	});

	it("moves orders, emails, sources and read names to the other vendor", async () => {
		await order("o1", "am", "S-1");
		await order("o2", "am", null);
		await email("e1", "Read", { readings: [reading(), reading({ vendor: "Other" })] });
		expect(await remove({ into: "rev" })).toMatchObject({ ok: true, moved: 2, into: "REV" });

		const [rev, ...rest] = await loadVendors(db);
		expect(rest).toEqual([]);
		expect(rev).toMatchObject({
			orders: 2,
			emailSources: "rev.com, andymark.com",
			changedBy: "Alex"
		});
		const moved = await db.select().from(table.orders).orderBy(table.orders.id);
		expect(moved.map((o) => [o.vendorId, o.orderKey, o.version])).toEqual([
			["rev", "rev/s1", 1],
			["rev", null, 1]
		]);
		const [e] = await emails();
		expect(e).toMatchObject({ vendorId: "rev", version: 2 });
		expect(e.readings.map((r) => r.vendor)).toEqual(["REV", "Other"]);
	});

	it("refuses when both have the same order number, changing nothing", async () => {
		await order("o1", "am", "7");
		await order("o2", "rev", "7");
		expect(await remove({ into: "rev" })).toEqual({
			ok: false,
			status: 409,
			message:
				"Both AndyMark and REV have order 7. Open its email, change the vendor there, save, then try again."
		});
		expect(await names()).toEqual(["AndyMark", "REV"]);
	});

	it("says so when the vendor is already gone", async () => {
		expect(await remove({ id: "nope" })).toMatchObject({ ok: false, status: 404 });
	});
});
