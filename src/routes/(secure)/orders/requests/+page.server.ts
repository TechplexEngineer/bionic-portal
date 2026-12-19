import { fail } from "@sveltejs/kit";
import { today as newYorkToday } from "$lib/orders/format";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "$lib/server/orders/access";
import { loadParts } from "$lib/server/orders/queries";
import {
	addRequest,
	checkEdit,
	checkNew,
	confirmSuggestion,
	editRequest,
	loadRequests,
	markOrdered,
	rejectSuggestion,
	removeRequest,
	restoreRequest,
	undoOrdered,
	type Errors,
	type Outcome
} from "$lib/server/orders/requests";
import type { Actions, PageServerLoad } from "./$types";

export const load = (async ({ locals, url }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	const [requests, parts] = await Promise.all([
		loadRequests(locals.db, user, today),
		loadParts(locals.db)
	]);
	return { ...requests, parts, today, edit: url.searchParams.get("edit") };
}) satisfies PageServerLoad;

const read = async (request: Request) => {
	const form = await request.formData();
	const text = (name: string) => {
		const value = form.get(name);
		return typeof value === "string" ? value : "";
	};
	return { text };
};

const problem = (id: string, result: Extract<Outcome, { ok: false }>) =>
	fail(result.status, { requestId: id, message: result.message });

const firstError = (errors: Errors) =>
	Object.values(errors)[0] ?? "Check the request and try again.";

export const actions = {
	add: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const { text } = await read(request);
		const values = {
			item: text("item"),
			qty: text("qty"),
			vendor: text("vendor"),
			part: text("part")
		};
		const checked = checkNew(values);
		if (!checked.ok) {
			return fail(400, { values, errors: checked.errors, message: firstError(checked.errors) });
		}
		// The requester is the signed-in person, whatever the form says.
		const added = await addRequest(
			locals.db,
			{ id: user.id, name: await displayName(locals.db, user) },
			checked.fields
		);
		return { notice: `Added “${checked.fields.item}”.`, added };
	},
	edit: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const { text } = await read(request);
		const id = text("id");
		const values = {
			item: text("item"),
			qty: text("qty"),
			vendor: text("vendor"),
			part: text("part"),
			url: text("url"),
			notes: text("notes")
		};
		const checked = checkEdit(values);
		if (!checked.ok) {
			return fail(400, {
				requestId: id,
				values,
				errors: checked.errors,
				message: firstError(checked.errors)
			});
		}
		const result = await editRequest(locals.db, user, id, checked.fields);
		return result.ok ? { saved: id } : problem(id, result);
	},
	remove: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const id = (await read(request)).text("id");
		const result = await removeRequest(locals.db, user, id);
		return result.ok ? { removed: { id, item: result.item } } : problem(id, result);
	},
	restore: async ({ locals, request }) => {
		const user = requireOrdersUser(locals);
		const id = (await read(request)).text("id");
		const result = await restoreRequest(locals.db, user, id);
		return result.ok ? { restored: id } : problem(id, result);
	},
	mark: async ({ locals, request }) => {
		const admin = requireOrdersAdmin(locals);
		const id = (await read(request)).text("id");
		const result = await markOrdered(locals.db, id, await displayName(locals.db, admin));
		return result.ok ? { marked: id } : problem(id, result);
	},
	confirm: async ({ locals, request }) => {
		requireOrdersAdmin(locals);
		const { text } = await read(request);
		const id = text("id");
		const result = await confirmSuggestion(locals.db, id, text("line"));
		return result.ok ? { confirmed: id } : problem(id, result);
	},
	reject: async ({ locals, request }) => {
		requireOrdersAdmin(locals);
		const { text } = await read(request);
		const id = text("id");
		const result = await rejectSuggestion(locals.db, id, text("line"));
		return result.ok ? { rejected: id } : problem(id, result);
	},
	undo: async ({ locals, request }) => {
		requireOrdersAdmin(locals);
		const { text } = await read(request);
		const id = text("id");
		const result = await undoOrdered(locals.db, id, text("seen"));
		return result.ok ? { undone: id } : problem(id, result);
	}
} satisfies Actions;
