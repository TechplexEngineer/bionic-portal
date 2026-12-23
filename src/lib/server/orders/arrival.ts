import { and, eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orders } from "$lib/server/db/schema";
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
