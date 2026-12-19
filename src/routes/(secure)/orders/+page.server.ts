import { fail } from "@sveltejs/kit";
import { and, eq, ne, sql } from "drizzle-orm";
import { today as newYorkToday } from "$lib/orders/format";
import { orders } from "$lib/server/db/schema";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "$lib/server/orders/access";
import { refreshParcels } from "$lib/server/orders/easypost";
import { loadOrderList, loadParts } from "$lib/server/orders/queries";
import { syncOrders } from "$lib/server/orders/sync";
import type { Actions, PageServerLoad } from "./$types";

export const load = (async ({ locals, url }) => {
	const user = requireOrdersUser(locals);
	const today = newYorkToday();
	const older = url.searchParams.get("older") === "1";
	const open = url.searchParams.get("open");
	const viewer = { isAdmin: user.role === "admin", name: await displayName(locals.db, user) };
	const [list, parts] = await Promise.all([
		loadOrderList(locals.db, { older, open, today, viewer }),
		loadParts(locals.db)
	]);
	return { ...list, parts, older, open, today };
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
		const changed = await locals.db
			.update(orders)
			.set({
				status: "Delivered",
				arrivedBy: await displayName(locals.db, admin),
				updatedAt: new Date(),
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
	}
} satisfies Actions;
