import { error, fail } from "@sveltejs/kit";
import { canManageItems } from "$lib/orders/access";
import { today as newYorkToday } from "$lib/orders/format";
import { displayName, requireItemsManager, requireOrdersUser } from "$lib/server/orders/access";
import {
	adjustItem,
	canSeparate,
	countItem,
	editItem,
	loadItem,
	mergeItems,
	removeItem,
	separatePart,
	type Result
} from "$lib/server/orders/inventory";
import type { Actions, PageServerLoad, RequestEvent } from "./$types";

export const load = (async ({ locals, params }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	const found = await loadItem(locals.db, params.id, today);
	if (!found) error(404, "This item no longer exists. It may have been merged into another one.");
	const canManage = canManageItems(user);
	return {
		...found,
		others: canManage ? found.others : [],
		today,
		canManage,
		canSeparate: canManage && canSeparate(found.item)
	};
}) satisfies PageServerLoad;

type Text = (name: string) => string;
type Run = (db: App.Locals["db"], id: string, text: Text, who: { by: string }) => Promise<Result>;

/** One change to the item, by someone `allowed` lets through. */
const action =
	(allowed: typeof requireOrdersUser, run: Run) =>
	async ({ locals, params, request }: RequestEvent) => {
		const user = allowed(locals);
		const form = await request.formData();
		const text: Text = (name) => {
			const value = form.get(name);
			return typeof value === "string" ? value : "";
		};
		const by = await displayName(locals.db, user);
		const result = await run(locals.db, params.id, text, { by });
		if (!result.ok) return fail(result.status, { message: result.message });
		return { id: result.id, notice: result.notice };
	};

export const actions = {
	count: action(requireOrdersUser, (db, id, text, who) =>
		countItem(db, id, { qty: text("qty"), note: text("note") }, who)
	),
	adjust: action(requireOrdersUser, (db, id, text, who) =>
		adjustItem(
			db,
			id,
			{ qty: text("qty"), note: text("note"), how: text("how") === "add" ? "add" : "use" },
			who
		)
	),
	edit: action(requireOrdersUser, (db, id, text, who) =>
		editItem(
			db,
			id,
			{
				name: text("name"),
				partNumber: text("partNumber"),
				location: text("location"),
				notes: text("notes")
			},
			who
		)
	),
	merge: action(requireItemsManager, (db, id, text, who) => mergeItems(db, id, text("from"), who)),
	separate: action(requireItemsManager, (db, id, text, who) =>
		separatePart(db, id, { vendorId: text("vendorId"), key: text("key") }, who)
	),
	remove: action(requireItemsManager, (db, id, _, who) => removeItem(db, id, true, who)),
	restore: action(requireItemsManager, (db, id, _, who) => removeItem(db, id, false, who))
} satisfies Actions;
