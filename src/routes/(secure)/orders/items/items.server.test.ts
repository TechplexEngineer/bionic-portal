import { beforeEach, describe, expect, it } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { addItem, loadItems } from "$lib/server/orders/inventory";
import { addUser, createTestDb } from "$lib/server/orders/testDb";
import { actions as itemActions, load as loadPage } from "./[id]/+page.server";
import { actions, load } from "./+page.server";

let db: DbInstance;
let id: string;
let other: string;
beforeEach(async () => {
	db = createTestDb();
	const add = async (name: string) => {
		const details = { name, qty: "5", partNumber: "", location: "", notes: "" };
		const r = await addItem(db, details, { by: "Sam" });
		return r.ok ? r.id : "";
	};
	id = await add("Gear");
	other = await add("Gear 20T");
});

const event = (role: string | null, body: Record<string, string> = {}) => {
	const form = new FormData();
	for (const [k, v] of Object.entries(body)) form.set(k, v);
	return {
		locals: { db, user: role ? addUser(db, role) : null },
		params: { id },
		request: new Request("http://localhost/orders/items", { method: "POST", body: form })
	} as never;
};
const items = async () => (await loadItems(db, "2026-12-23")).items;

describe("who may do what with items", () => {
	it("shows the pages to every orders role, not to parents or visitors", async () => {
		for (const [role, canManage] of [
			["user", false],
			["mentor", true],
			["admin", true]
		] as const) {
			expect(await load(event(role))).toMatchObject({ canManage });
			const page = await loadPage(event(role));
			expect(page).toMatchObject({ canManage });
			expect((page as { others: unknown[] }).others).toHaveLength(canManage ? 1 : 0);
		}
		for (const page of [load, loadPage]) {
			await expect(page(event("parent"))).rejects.toMatchObject({ status: 403 });
			await expect(page(event(null))).rejects.toMatchObject({ status: 401 });
		}
	});

	it("lets students add, count, use and edit", async () => {
		expect(await actions.add(event("user", { name: "Chain", qty: "2" }))).toMatchObject({
			notice: "Added “Chain”."
		});
		expect(await actions.count(event("user", { id, qty: "4" }))).toMatchObject({
			notice: "Counted 4 of “Gear”."
		});
		expect(await itemActions.adjust(event("user", { qty: "1", how: "use" }))).toMatchObject({ id });
		expect(await itemActions.edit(event("user", { name: "Gear 18T" }))).toMatchObject({ id });
		expect((await items()).find((i) => i.id === id)).toMatchObject({ name: "Gear 18T", onHand: 3 });
	});

	it("refuses students and parents what only mentors and admins may do", async () => {
		for (const role of ["user", "parent"]) {
			for (const run of [
				() => itemActions.merge(event(role, { from: other })),
				() => itemActions.separate(event(role)),
				() => itemActions.remove(event(role)),
				() => itemActions.restore(event(role)),
				() => actions.start(event(role)),
				() => actions.finish(event(role))
			]) {
				await expect(run()).rejects.toMatchObject({ status: 403 });
			}
		}
		expect(await items()).toHaveLength(2);
		expect(await db.select().from(table.inventoryCounts)).toEqual([]);
	});

	it.each(["mentor", "admin"])("lets a %s merge", async (role) => {
		expect(await itemActions.merge(event(role, { from: other }))).toMatchObject({ id });
		expect((await items()).map((i) => i.onHand)).toEqual([10]);
	});

	it("answers a parent's add with 403 and an unknown item with 404", async () => {
		await expect(actions.add(event("parent", { name: "x", qty: "1" }))).rejects.toMatchObject({
			status: 403
		});
		id = "nope";
		await expect(loadPage(event("user"))).rejects.toMatchObject({ status: 404 });
		expect(await itemActions.count(event("user", { qty: "1" }))).toMatchObject({ status: 404 });
	});
});
