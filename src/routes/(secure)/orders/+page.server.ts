import { fail } from "@sveltejs/kit";
import { and, eq, ne, sql } from "drizzle-orm";
import { today as newYorkToday } from "$lib/orders/format";
import { orders } from "$lib/server/db/schema";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "$lib/server/orders/access";
import { markArrivedBefore, openOrderDays, undoArrived } from "$lib/server/orders/arrival";
import { refreshParcels } from "$lib/server/orders/easypost";
import { loadOrderList, loadParts } from "$lib/server/orders/queries";
import { syncOrders } from "$lib/server/orders/sync";
import type { Actions, PageServerLoad } from "./$types";

export const load = (async ({ locals, url }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	const older = url.searchParams.get("older") === "1";
	const open = url.searchParams.get("open");
	const isAdmin = user.role === "admin";
	const viewer = { isAdmin, name: await displayName(locals.db, user) };
	const [list, parts, openDays] = await Promise.all([
		loadOrderList(locals.db, { older, open, today, viewer }),
		loadParts(locals.db),
		isAdmin ? openOrderDays(locals.db) : []
	]);
	return { ...list, parts, openDays, older, open, today };
}) satisfies PageServerLoad;

export const actions = {
	check: async ({ locals, platform, fetch }) => {
		requireOrdersAdmin(locals);
		const env = platform!.env;
		const { ok, message } = await syncOrders({ db: locals.db, env, fetch, maxRead: 5 });
		if (env.EASYPOST_API_KEY) await refreshParcels(locals.db, fetch, env.EASYPOST_API_KEY);
		return ok ? { message } : fail(502, { message });
	},
	arrived: async ({ locals, request }) => {
		const admin = requireOrdersAdmin(locals);
		const orderId = String((await request.formData()).get("id") ?? "");
		// `updatedAt` stays, so that undoing this doesn't make a quiet order look fresh.
		const changed = await locals.db
			.update(orders)
			.set({
				status: "Delivered",
				arrivedBy: await displayName(locals.db, admin),
				version: sql`${orders.version} + 1`
			})
			.where(and(eq(orders.id, orderId), ne(orders.status, "Delivered")))
			.returning({ id: orders.id });
		if (!changed.length) {
			return fail(409, {
				orderId,
				message: "This order is already delivered or no longer exists. Reload to see it."
			});
		}
		return { orderId };
	},
	arrivedBefore: async ({ locals, request }) => {
		const admin = requireOrdersAdmin(locals);
		const before = String((await request.formData()).get("before") ?? "");
		// Later than today would include orders that were only just placed.
		if (!/^\d{4}-\d\d-\d\d$/.test(before) || before > newYorkToday()) {
			return fail(400, { bulk: "Choose a date that is not after today." });
		}
		const count = await markArrivedBefore(locals.db, before, await displayName(locals.db, admin));
		return { bulk: `Marked ${count} ${count === 1 ? "order" : "orders"} as arrived.` };
	},
	undoArrived: async ({ locals, request }) => {
		requireOrdersAdmin(locals);
		const orderId = String((await request.formData()).get("id") ?? "");
		if (await undoArrived(locals.db, orderId)) return { orderId };
		return fail(409, {
			orderId,
			message: "This order changed or is no longer marked as arrived. Reload to see it."
		});
	}
} satisfies Actions;
