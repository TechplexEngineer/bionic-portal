import { fail } from "@sveltejs/kit";
import { today as newYorkToday } from "$lib/orders/format";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "$lib/server/orders/access";
import {
	changedLine,
	loadVendors,
	removedNotice,
	removeVendor,
	MAX_INSTRUCTIONS,
	tooLong,
	UNKNOWN_VENDOR,
	QuotaReached,
	saveVendor,
	savedNotice,
	tryInstructions
} from "$lib/server/orders/vendors";
import type { Actions, PageServerLoad } from "./$types";

const NO_AI = "Trying instructions needs the AI, which isn’t available here.";

export const load = (async ({ locals, url }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	const vendors = await loadVendors(locals.db);
	const id = url.searchParams.get("id");
	const current = vendors.find((v) => v.id === id) ?? vendors[0] ?? null;
	return {
		isAdmin: user.role === "admin",
		currentId: current?.id ?? null,
		vendors: vendors.map((v) => ({
			id: v.id,
			name: v.name,
			from: v.emailSources,
			senderDecides: v.senderDecides,
			text: v.instructions,
			by: changedLine(v, today),
			waiting: v.waiting,
			orders: v.orders
		}))
	};
}) satisfies PageServerLoad;

const fields = async (request: Request) => {
	const form = await request.formData();
	return {
		id: String(form.get("id") ?? ""),
		from: String(form.get("from") ?? ""),
		senderDecides: form.has("senderDecides"),
		text: String(form.get("text") ?? "")
	};
};

export const actions = {
	save: async ({ locals, request }) => {
		const admin = requireOrdersAdmin(locals);
		const { id, from, senderDecides, text } = await fields(request);
		const result = await saveVendor(locals.db, {
			id,
			emailSources: from,
			senderDecides,
			instructions: text,
			by: await displayName(locals.db, admin)
		});
		if (!result.ok) return fail(result.status, { message: result.message, from, text });
		return { notice: savedNotice(result.name, result.waiting), from: result.emailSources };
	},
	remove: async ({ locals, request }) => {
		const admin = requireOrdersAdmin(locals);
		const form = await request.formData();
		const result = await removeVendor(locals.db, {
			id: String(form.get("id") ?? ""),
			into: String(form.get("into") ?? ""),
			by: await displayName(locals.db, admin)
		});
		if (!result.ok) return fail(result.status, { message: result.message });
		return { removed: removedNotice(result.name, result.moved, result.into) };
	},
	try: async ({ locals, request, platform }) => {
		requireOrdersAdmin(locals);
		const { id, from, text } = await fields(request);
		const env = platform?.env;
		if (!env?.AI) return fail(503, { message: NO_AI, from, text });
		if (text.trim().length > MAX_INSTRUCTIONS) {
			return fail(400, { message: tooLong(text.trim().length), from, text });
		}
		if (!(await loadVendors(locals.db)).some((v) => v.id === id)) {
			return fail(404, { message: UNKNOWN_VENDOR, from, text });
		}
		try {
			const results = await tryInstructions(
				{ db: locals.db, env: { AI: env.AI, ORDERS_AI_MODEL: env.ORDERS_AI_MODEL } },
				{ id, instructions: text.trim() }
			);
			return { tried: { id, results } };
		} catch (e) {
			if (e instanceof QuotaReached) return fail(503, { message: e.message, from, text });
			throw e;
		}
	}
} satisfies Actions;
