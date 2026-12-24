import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orderItems, orderParcels, orders, orderVendors } from "$lib/server/db/schema";
import { compactKey, orderKey, vendorKey } from "$lib/orders/text";
import type { Reading } from "$lib/orders/types";
import { inChunks } from "./batch";
import { firstEmailAt, isFarApart, orderDay } from "./orderDay";
import { matchVendorByAddress } from "./vendorMatch";

export type Vendor = typeof orderVendors.$inferSelect;
export type OrderWithParts = typeof orders.$inferSelect & {
	vendor: Vendor;
	/** Its printed date, else the day of its first email. */
	day: string | null;
	items: (typeof orderItems.$inferSelect)[];
	parcels: (typeof orderParcels.$inferSelect)[];
};

export const UNKNOWN_VENDOR = "Unknown vendor";

/** Mailboxes, shops and carriers that send for many vendors, so they can't identify one. */
const SHARED_DOMAINS = [
	"gmail.com",
	"googlemail.com",
	"outlook.com",
	"hotmail.com",
	"live.com",
	"msn.com",
	"yahoo.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"aol.com",
	"proton.me",
	"protonmail.com",
	"comcast.net",
	"verizon.net",
	"shopify.com",
	"shopifyemail.com",
	"shipstation.com",
	"vify.io",
	"squareup.com",
	"square.com",
	"paypal.com",
	"stripe.com",
	"ups.com",
	"fedex.com",
	"usps.com",
	"dhl.com"
];

const isShared = (domain: string) =>
	SHARED_DOMAINS.some((shared) => domain === shared || domain.endsWith(`.${shared}`));

export const vendorNameKey = (name: string): string => vendorKey(name) || name.trim().toLowerCase();

const CARRIERS = new Set(
	[
		"UPS",
		"United Parcel Service",
		"FedEx",
		"Federal Express",
		"USPS",
		"U.S. Postal Service",
		"United States Postal Service",
		"DHL",
		"DHL Express",
		"OnTrac",
		"LaserShip",
		"Amazon Logistics"
	].map(vendorKey)
);

/** The vendor a reading names, or "" when it names none or only the carrier. */
export const vendorOf = (reading: Pick<Reading, "vendor">): string =>
	CARRIERS.has(vendorKey(reading.vendor)) ? "" : reading.vendor.trim();

/** The vendor with this name, created when new. A blank name is kept as "Unknown vendor". */
export async function findOrCreateVendor(
	db: DbInstance,
	name: string,
	senderDomain?: string
): Promise<Vendor> {
	const given = name.trim();
	const shown = given || UNKNOWN_VENDOR;
	const nameKey = vendorNameKey(shown);
	const find = () =>
		db.select().from(orderVendors).where(eq(orderVendors.nameKey, nameKey)).limit(1);

	const [existing] = await find();
	if (existing) return existing;
	let domain = (senderDomain ?? "").trim().toLowerCase();
	if (!given || isShared(domain)) domain = "";
	if (domain) {
		const vendors = await db.select({ emailSources: orderVendors.emailSources }).from(orderVendors);
		if (matchVendorByAddress(`orders@${domain}`, vendors)) domain = "";
	}
	await db
		.insert(orderVendors)
		.values({
			name: shown,
			nameKey,
			emailSources: domain,
			createdAt: new Date()
		})
		.onConflictDoNothing();
	const [created] = await find();
	return created;
}

export async function loadOrder(db: DbInstance, id: string): Promise<OrderWithParts | null> {
	const [row] = await db
		.select({ order: orders, vendor: orderVendors, firstEmail: firstEmailAt })
		.from(orders)
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.where(eq(orders.id, id))
		.limit(1);
	if (!row) return null;
	const items = await db
		.select()
		.from(orderItems)
		.where(eq(orderItems.orderId, id))
		.orderBy(asc(orderItems.position));
	const parcels = await db
		.select()
		.from(orderParcels)
		.where(eq(orderParcels.orderId, id))
		.orderBy(asc(orderParcels.createdAt));
	const day = orderDay(row.order.orderDate, row.firstEmail);
	return { ...row.order, vendor: row.vendor, day, items, parcels };
}

export async function findOrderByKey(db: DbInstance, key: string): Promise<OrderWithParts | null> {
	const [row] = await db
		.select({ id: orders.id })
		.from(orders)
		.where(eq(orders.orderKey, key))
		.limit(1);
	return row ? loadOrder(db, row.id) : null;
}

/**
 * The vendor's orders from around `emailDay` with the reading's purchase order. Customers use one again,
 * so an order with another number of its own is left out.
 */
export async function ordersWithPo(
	db: DbInstance,
	reading: Reading,
	emailDay: string
): Promise<string[]> {
	const po = compactKey(reading.poNumber ?? "");
	const vendor = vendorOf(reading);
	if (!po || !vendor) return [];
	const number = compactKey(reading.orderNumber);
	const rows = await db
		.select({
			id: orders.id,
			orderNumber: orders.orderNumber,
			poNumber: orders.poNumber,
			orderDate: orders.orderDate,
			firstEmail: firstEmailAt
		})
		.from(orders)
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.where(
			and(
				eq(orderVendors.nameKey, vendorNameKey(vendor)),
				// Orders from before purchase orders were kept can have theirs as the order number.
				or(isNotNull(orders.poNumber), eq(orders.orderKey, orderKey(vendor, po)!))
			)
		);
	const day = reading.orderDate ?? emailDay;
	return rows
		.filter((o) => {
			const own = compactKey(o.orderNumber ?? "");
			if (own !== po && compactKey(o.poNumber ?? "") !== po) return false;
			if (number && own && own !== number && own !== po) return false;
			return !isFarApart(orderDay(o.orderDate, o.firstEmail), day);
		})
		.map((o) => o.id);
}

/**
 * The order a reading is about: by vendor and number, else by purchase order when only one order fits,
 * else by one of its tracking numbers. `emailDay` is the New York day the email arrived.
 */
export async function findOrder(
	db: DbInstance,
	reading: Reading,
	emailDay: string
): Promise<OrderWithParts | null> {
	const number = compactKey(reading.orderNumber);
	const vendor = vendorOf(reading);
	if (number && vendor) {
		const found = await findOrderByKey(db, orderKey(vendor, number)!);
		if (found) return found;
	} else if (number && reading.type === "shipping") {
		// A carrier's own email: the number will do when only one order has it.
		const rows = await db
			.select({ id: orders.id })
			.from(orders)
			.where(eq(sql`substr(${orders.orderKey}, instr(${orders.orderKey}, '/') + 1)`, number))
			.limit(2);
		if (rows.length === 1) return loadOrder(db, rows[0].id);
	}
	const samePo = await ordersWithPo(db, reading, emailDay);
	if (samePo.length === 1) return loadOrder(db, samePo[0]);

	const keys = [...new Set(reading.parcels.map((p) => compactKey(p.trackingNumber)))].filter(
		Boolean
	);
	const candidates: { id: string; orderNumber: string | null }[] = [];
	for (const chunk of inChunks(keys)) {
		candidates.push(
			...(await db
				.select({ id: orders.id, orderNumber: orders.orderNumber })
				.from(orderParcels)
				.innerJoin(orders, eq(orderParcels.orderId, orders.id))
				.where(inArray(orderParcels.trackingKey, chunk))
				.orderBy(desc(orders.createdAt)))
		);
	}
	// Two orders can share a parcel, so a different order number means a different order.
	const sameNumber = candidates.find((c) => number && compactKey(c.orderNumber ?? "") === number);
	const match = sameNumber ?? candidates.find((c) => !number || !compactKey(c.orderNumber ?? ""));
	return match ? loadOrder(db, match.id) : null;
}
