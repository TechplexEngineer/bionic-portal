import { and, eq, isNotNull, ne, not, or, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orders } from "$lib/server/db/schema";
import { firstEmailAt, onOrAfter, orderDay } from "./orderDay";
import { emailsOf, readingsAbout, statusFrom } from "./parcels";
import { loadOrder } from "./store";

/**
 * Takes back an arrival a person marked. The order gets the status its parcels and emails give it
 * now, as either may have changed since. False when nobody marked it or it changed meanwhile.
 */
export async function undoArrived(db: DbInstance, orderId: string): Promise<boolean> {
	const order = await loadOrder(db, orderId);
	if (!order?.arrivedBy) return false;
	const { readings } = await emailsOf(db, orderId);
	const status = statusFrom(
		order.parcels,
		readings.flatMap((r) => readingsAbout(order, r))
	);
	const changed = await db
		.update(orders)
		.set({ status, arrivedBy: null, version: order.version + 1 })
		.where(and(eq(orders.id, orderId), eq(orders.version, order.version)))
		.returning({ id: orders.id });
	return changed.length > 0;
}

/** The day of every order that is not Delivered; an order without any day is left out. */
export async function openOrderDays(db: DbInstance): Promise<string[]> {
	const rows = await db
		.select({ orderDate: orders.orderDate, firstEmail: firstEmailAt })
		.from(orders)
		.where(ne(orders.status, "Delivered"));
	return rows.flatMap((o) => orderDay(o.orderDate, o.firstEmail) ?? []);
}

/**
 * Marks every order from before `day` as arrived, tracked or not, and returns how many. `updatedAt`
 * stays, so that undoing one doesn't make a quiet order look fresh.
 */
export async function markArrivedBefore(
	db: DbInstance,
	day: string,
	arrivedBy: string
): Promise<number> {
	const changed = await db
		.update(orders)
		.set({ status: "Delivered", arrivedBy, version: sql`${orders.version} + 1` })
		.where(
			and(
				ne(orders.status, "Delivered"),
				or(isNotNull(orders.orderDate), sql`${firstEmailAt} is not null`),
				not(onOrAfter(day))
			)
		)
		.returning({ id: orders.id });
	return changed.length;
}
