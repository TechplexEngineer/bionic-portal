import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { addUser, createTestDb } from "$lib/server/orders/testDb";
import { actions, load } from "./+page.server";

let db: DbInstance;
beforeEach(async () => {
	db = createTestDb();
	await db.insert(table.orderVendors).values({
		id: "am",
		name: "AndyMark",
		nameKey: "andymark",
		emailSources: "andymark.com",
		createdAt: new Date()
	});
});

const event = (role: string | null, body: Record<string, string> = {}, env: object = {}) => {
	const form = new FormData();
	for (const [k, v] of Object.entries({ id: "am", from: "andymark.com", text: "Hi", ...body })) {
		form.set(k, v);
	}
	return {
		locals: { db, user: role ? addUser(db, role) : null },
		url: new URL("http://localhost/orders/vendors"),
		request: new Request("http://localhost/orders/vendors", { method: "POST", body: form }),
		platform: { env }
	} as never;
};
const instructions = async () => (await db.select().from(table.orderVendors))[0].instructions;

describe("vendors access", () => {
	it("lets every orders role load the page, but not parents or visitors", async () => {
		for (const role of ["user", "mentor", "admin"]) {
			expect(await load(event(role))).toMatchObject({ isAdmin: role === "admin" });
		}
		await expect(load(event("parent"))).rejects.toMatchObject({ status: 403 });
		await expect(load(event(null))).rejects.toMatchObject({ status: 401 });
	});

	it.each(["user", "mentor"])("refuses save and try from a %s", async (role) => {
		await expect(actions.save(event(role))).rejects.toMatchObject({ status: 403 });
		await expect(actions.try(event(role, {}, { AI: {} }))).rejects.toMatchObject({ status: 403 });
		expect(await instructions()).toBe("");
	});

	it("lets only an admin remove a vendor", async () => {
		await expect(actions.remove(event("mentor"))).rejects.toMatchObject({ status: 403 });
		expect(await actions.remove(event("admin"))).toEqual({ removed: "Removed AndyMark." });
		expect(await db.select().from(table.orderVendors)).toEqual([]);
	});

	it("saves for an admin with their name and reports the notice", async () => {
		const r = await actions.save(event("admin"));
		expect(r).toMatchObject({ notice: "Saved for AndyMark. New emails will be read this way." });
		expect(await instructions()).toBe("Hi");
	});

	it("saves the checkbox, which a form leaves out when it is off", async () => {
		const decides = async () => (await db.select().from(table.orderVendors))[0].senderDecides;
		await actions.save(event("admin", { senderDecides: "on" }));
		expect(await decides()).toBe(true);
		expect(await load(event("admin"))).toMatchObject({ vendors: [{ senderDecides: true }] });
		await actions.save(event("admin"));
		expect(await decides()).toBe(false);
	});

	it("keeps what was typed when validation fails", async () => {
		const r = await actions.save(event("admin", { from: "nope!", text: "Typed" }));
		expect(r).toMatchObject({ status: 400, data: { from: "nope!", text: "Typed" } });
		expect(await instructions()).toBe("");
	});

	it("says plainly when the AI is missing", async () => {
		const r = await actions.try(event("admin"));
		expect(r).toMatchObject({ status: 503, data: { text: "Hi" } });
		expect(vi.isMockFunction(r)).toBe(false);
	});

	it("refuses to try an unknown vendor or too long instructions", async () => {
		const env = { AI: { run: vi.fn() } };
		expect(await actions.try(event("admin", { id: "nope" }, env))).toMatchObject({ status: 404 });
		expect(await actions.try(event("admin", { text: "x".repeat(2001) }, env))).toMatchObject({
			status: 400,
			data: { message: expect.stringContaining("2000 characters") }
		});
		expect(env.AI.run).not.toHaveBeenCalled();
	});
});
