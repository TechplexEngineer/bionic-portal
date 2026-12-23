import { fail } from "@sveltejs/kit";
import { canManageItems } from "$lib/orders/access";
import { today as newYorkToday } from "$lib/orders/format";
import { displayName, requireItemsManager, requireOrdersUser } from "$lib/server/orders/access";
import {
	addItem,
	countItem,
	finishCount,
	loadItems,
	startCount
} from "$lib/server/orders/inventory";
import type { Actions, PageServerLoad } from "./$types";

export const load = (async ({ locals }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	return { ...(await loadItems(locals.db, today)), today, canManage: canManageItems(user) };
}) satisfies PageServerLoad;

const read = async (request: Request) => {
	const form = await request.formData();
	return (name: string) => {
		const value = form.get(name);
		return typeof value === "string" ? value : "";
	};
};

export const actions = {
	add: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const text = await read(request);
		const result = await addItem(
			locals.db,
			{
				name: text("name"),
				qty: text("qty"),
				partNumber: text("partNumber"),
				location: text("location"),
				notes: text("notes")
			},
			{ by: await displayName(locals.db, user) }
		);
		if (!result.ok) return fail(result.status, { problem: "add", message: result.message });
		return { added: result.id, notice: result.notice };
	},
	count: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const text = await read(request);
		const id = text("id");
		const result = await countItem(
			locals.db,
			id,
			{ qty: text("qty"), note: "" },
			{ by: await displayName(locals.db, user) }
		);
		if (!result.ok) return fail(result.status, { problem: id, message: result.message });
		return { notice: result.notice };
	},
	start: async ({ locals }) => {
		const user = requireItemsManager(locals);
		await startCount(locals.db, { by: await displayName(locals.db, user) });
		return { started: true };
	},
	finish: async ({ locals }) => {
		const user = requireItemsManager(locals);
		await finishCount(locals.db, { by: await displayName(locals.db, user) });
		return { notice: "The count is finished." };
	}
} satisfies Actions;
