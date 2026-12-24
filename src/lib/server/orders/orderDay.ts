import { and, gte, isNull, or, sql } from "drizzle-orm";
import { orders } from "$lib/server/db/schema";
import { daysBetween, localDate, startOfDay } from "$lib/orders/format";

/** When the first email linked to an order arrived, in milliseconds; null when none is. */
export const firstEmailAt = sql<number | null>`(
	select min(e.received_at) from order_email_links l
	join order_emails e on e.id = l.email_id
	where l.order_id = "orders"."id"
)`;

/**
 * An order's date: the one its emails print, else the New York day its first email arrived. The
 * second is never stored, so a date printed in a later email still wins.
 */
export const orderDay = (orderDate: string | null, firstEmail: number | null): string | null =>
	orderDate ?? (firstEmail === null ? null : localDate(new Date(firstEmail)));

/** Orders whose `orderDay` is `day` or later. Never null, so it is safe to negate. */
export const onOrAfter = (day: string) =>
	or(
		and(sql`${orders.orderDate} is not null`, gte(orders.orderDate, day)),
		and(isNull(orders.orderDate), sql`coalesce(${firstEmailAt}, 0) >= ${startOfDay(day).getTime()}`)
	)!;

/** Newest first; an order without any day goes last. */
export const newestFirst = (a: string | null, b: string | null): number =>
	a === b ? 0 : (a ?? "") < (b ?? "") ? 1 : -1;

const TRACKING_WINDOW_DAYS = 45;
/** Parcels are only tracked when their order is from this day or later. */
export const trackedSince = (today: string): string => {
	const [y, m, d] = today.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d - TRACKING_WINDOW_DAYS)).toISOString().slice(0, 10);
};

const SAME_ORDER_DAYS = 180;
/** Too far apart to be one order. A number that comes back after this long is likely a new order's. */
export const isFarApart = (a: string | null, b: string | null): boolean =>
	a !== null && b !== null && Math.abs(daysBetween(a, b)) > SAME_ORDER_DAYS;
