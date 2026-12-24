import { and, asc, count, desc, eq, inArray, not, or, type SQL } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import {
	orderEmailAttachments,
	orderEmailLinks,
	orderEmails,
	orderItems,
	orderParcels,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import { localDate, trackingUrl } from "$lib/orders/format";
import type { OrderInput } from "$lib/orders/requests";
import type { Part } from "$lib/orders/search";
import { orderGroup, orderNote, parcelNote, shownStatus } from "$lib/orders/status";
import { compactKey, itemKey, orderKey } from "$lib/orders/text";
import type { OrderStatus, ShownStatus } from "$lib/orders/types";
import { firstEmailAt, newestFirst, onOrAfter, orderDay } from "./orderDay";
import { TO_REVIEW } from "./waiting";

/** Dates are New York days, YYYY-MM-DD; the page writes them out. */
export type OrderView = {
	id: string;
	vendor: string;
	date: string | null;
	shown: ShownStatus;
	group: ReturnType<typeof orderGroup>;
	summary: string;
	orderNumber: string | null;
	/** Null when it is the order number too. */
	poNumber: string | null;
	totalCents: number | null;
	parcels: { label: string; url: string | null; note: string }[];
	note: string;
	items: {
		name: string;
		sku: string;
		qty: number;
		unitCents: number | null;
		totalCents: number | null;
	}[];
	emails: { id: string; day: string; subject: string; did: string }[];
	receipt: { emailId: string; attachmentId: string } | null;
	correctEmailId: string | null;
	canMarkArrived: boolean;
	canUndoArrived: boolean;
};

type Viewer = { isAdmin: boolean; name: string };

const groupBy = <T>(rows: T[], key: (row: T) => string): Map<string, T[]> => {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const group = groups.get(key(row));
		if (group) group.push(row);
		else groups.set(key(row), [row]);
	}
	return groups;
};

/** Everything ever bought, one entry for each vendor and part, for the search. */
export async function loadParts(db: DbInstance): Promise<Part[]> {
	const found = await db
		.select({
			orderId: orders.id,
			date: orders.orderDate,
			firstEmail: firstEmailAt,
			vendor: orderVendors.name,
			vendorKey: orderVendors.nameKey,
			name: orderItems.name,
			sku: orderItems.sku,
			qty: orderItems.qty,
			unitCents: orderItems.unitCents
		})
		.from(orderItems)
		.innerJoin(orders, eq(orderItems.orderId, orders.id))
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.orderBy(desc(orders.createdAt), asc(orders.id), asc(orderItems.position));
	const rows = found
		.map((r) => ({ ...r, day: orderDay(r.date, r.firstEmail) }))
		.sort((a, b) => newestFirst(a.day, b.day));

	const parts = new Map<string, Part>();
	for (const { orderId, day, vendor, vendorKey, name, sku, qty, unitCents } of rows) {
		const key = `${vendorKey}/${itemKey({ sku, name })}`;
		let part = parts.get(key);
		if (!part) parts.set(key, (part = { key, name, sku, vendor, purchases: [] }));
		const last = part.purchases.at(-1);
		if (last?.orderId === orderId) {
			last.qty += qty;
			last.unitCents ??= unitCents;
		} else part.purchases.push({ orderId, date: day, qty, unitCents });
	}
	return [...parts.values()];
}

const yearBefore = (day: string) => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;

const webAddress = (url: string | null) => (url && /^https?:\/\//i.test(url) ? url : null);

/** "Order S-1015: quantity changed" without the order, which the reader is already looking at. */
const withoutOrder = (result: string) => {
	const text = result.replace(/^[^:]*: /, "");
	return text.charAt(0).toLowerCase() + text.slice(1);
};

/**
 * Orders of the last 12 months, newest first; `older` lists them all and `open` adds one order by
 * id. The child rows are joined with the same condition, so the number of queries and bound values
 * stays the same however many orders there are.
 */
export async function loadOrderList(
	db: DbInstance,
	{
		older,
		open,
		today,
		viewer = { isAdmin: false, name: "" }
	}: { older: boolean; open: string | null; today: string; viewer?: Viewer }
): Promise<{ orders: OrderView[]; hasOlder: boolean }> {
	const recent = or(onOrAfter(yearBefore(today)), open ? eq(orders.id, open) : undefined)!;
	const listed: SQL | undefined = older ? undefined : recent;

	const found = await db
		.select({ order: orders, vendor: orderVendors.name, firstEmail: firstEmailAt })
		.from(orders)
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.where(listed)
		.orderBy(desc(orders.createdAt), asc(orders.id));
	const rows = found
		.map((r) => ({ ...r, day: orderDay(r.order.orderDate, r.firstEmail) }))
		.sort((a, b) => newestFirst(a.day, b.day));
	const hasOlder =
		!older &&
		(await db.select({ id: orders.id }).from(orders).where(not(recent)).limit(1)).length > 0;
	if (!rows.length) return { orders: [], hasOlder };

	const items = await db
		.select({ item: orderItems })
		.from(orderItems)
		.innerJoin(orders, eq(orderItems.orderId, orders.id))
		.where(listed)
		.orderBy(asc(orderItems.position));
	const parcels = await db
		.select({ parcel: orderParcels })
		.from(orderParcels)
		.innerJoin(orders, eq(orderParcels.orderId, orders.id))
		.where(listed)
		.orderBy(asc(orderParcels.createdAt));
	const linked = await db
		.select({
			orderId: orderEmailLinks.orderId,
			did: orderEmailLinks.did,
			applied: orderEmailLinks.applied,
			id: orderEmails.id,
			subject: orderEmails.subject,
			receivedAt: orderEmails.receivedAt,
			status: orderEmails.status,
			reviewedBy: orderEmails.reviewedBy,
			readings: orderEmails.readings
		})
		.from(orderEmailLinks)
		.innerJoin(orders, eq(orderEmailLinks.orderId, orders.id))
		.innerJoin(orderEmails, eq(orderEmailLinks.emailId, orderEmails.id))
		.where(listed)
		.orderBy(asc(orderEmails.receivedAt));
	const pdfs = await db
		.select({ emailId: orderEmailAttachments.emailId, attachmentId: orderEmailAttachments.id })
		.from(orderEmailAttachments)
		.innerJoin(orderEmailLinks, eq(orderEmailAttachments.emailId, orderEmailLinks.emailId))
		.innerJoin(orders, eq(orderEmailLinks.orderId, orders.id))
		.where(and(eq(orderEmailAttachments.contentType, "application/pdf"), listed));
	// An email that waits for review has changed nothing yet, so it is not linked to its order.
	const waiting = await db
		.select({
			id: orderEmails.id,
			subject: orderEmails.subject,
			receivedAt: orderEmails.receivedAt,
			result: orderEmails.result,
			readings: orderEmails.readings
		})
		.from(orderEmails)
		.where(inArray(orderEmails.status, TO_REVIEW));

	const itemsOf = groupBy(items, (r) => r.item.orderId);
	const parcelsOf = groupBy(parcels, (r) => r.parcel.orderId);
	const emailsOf = groupBy(linked, (r) => r.orderId);
	const pdfOf = new Map(pdfs.map((p) => [p.emailId, p]));
	const waitingFor = groupBy(
		waiting.flatMap((email) => {
			const keys = new Set(email.readings.map((r) => orderKey(r.vendor, r.orderNumber)));
			return [...keys].flatMap((key) => (key ? [{ key, email }] : []));
		}),
		(r) => r.key
	);

	const corrector = (name: string | null) => {
		if (!viewer.isAdmin || !name) return "an admin";
		return name === viewer.name ? "you" : name;
	};

	const views = rows.map(({ order, vendor, day }): OrderView => {
		const lines = (itemsOf.get(order.id) ?? []).map(({ item }) => ({
			name: item.name,
			sku: item.sku,
			qty: item.qty,
			unitCents: item.unitCents,
			totalCents: item.unitCents === null ? null : Math.round(item.qty * item.unitCents)
		}));
		const boxes = (parcelsOf.get(order.id) ?? []).map((r) => r.parcel);
		const history = emailsOf.get(order.id) ?? [];
		const status = order.status as OrderStatus;
		const stored = { ...order, orderDate: day, status, parcels: boxes };
		const shown = shownStatus(stored, today);

		const sources = history
			.filter((e) => e.applied && e.readings.some((r) => r.type === "order"))
			.reverse();
		const emails = [
			...history.map((e) => ({
				id: e.id,
				at: e.receivedAt,
				subject: e.subject,
				did: e.status === "Corrected" ? `${e.did}, corrected by ${corrector(e.reviewedBy)}` : e.did
			})),
			...(waitingFor.get(order.orderKey ?? "") ?? [])
				.filter(({ email }) => !history.some((e) => e.id === email.id))
				.map(({ email }) => ({
					id: email.id,
					at: email.receivedAt,
					subject: email.subject,
					did: `Waiting for ${viewer.isAdmin ? "your review" : "an admin"}${
						email.result ? `: ${withoutOrder(email.result)}` : ""
					}`
				}))
		].sort((a, b) => a.at.getTime() - b.at.getTime());

		return {
			id: order.id,
			vendor,
			date: day,
			shown,
			group: orderGroup(shown, day, today),
			summary: lines.length
				? lines[0].name + (lines.length > 1 ? ` + ${lines.length - 1} more` : "")
				: "",
			orderNumber: order.orderNumber,
			poNumber:
				compactKey(order.poNumber ?? "") === compactKey(order.orderNumber ?? "")
					? null
					: order.poNumber,
			totalCents:
				order.totalCents ??
				(lines.length && lines.every((l) => l.totalCents !== null)
					? lines.reduce((sum, l) => sum + l.totalCents!, 0)
					: null),
			parcels: boxes.map((p) => ({
				label: `${p.carrier || "Parcel"} …${p.trackingNumber.slice(-6)}`,
				url: trackingUrl(p.carrier, p.trackingNumber) ?? webAddress(p.publicUrl),
				note: parcelNote(p, today)
			})),
			note: orderNote(stored, shown, today),
			items: lines,
			emails: emails.map(({ id, at, subject, did }) => ({ id, day: localDate(at), subject, did })),
			receipt: sources.map((e) => pdfOf.get(e.id)).find((pdf) => pdf) ?? null,
			correctEmailId: sources[0]?.id ?? null,
			// Even with a parcel: tracking for backfilled orders is often gone, so a person decides.
			canMarkArrived: shown !== "Delivered",
			canUndoArrived: order.arrivedBy !== null
		};
	});
	return { orders: views, hasOlder };
}

export async function countToReview(db: DbInstance): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(orderEmails)
		.where(inArray(orderEmails.status, TO_REVIEW));
	return row.n;
}

/** Orders of `since` (YYYY-MM-DD) or later, oldest first, for matching part requests. */
export async function loadRequestOrders(db: DbInstance, since: string): Promise<OrderInput[]> {
	const recent = onOrAfter(since);
	const rows = await db
		.select({
			id: orders.id,
			vendor: orderVendors.name,
			orderNumber: orders.orderNumber,
			date: orders.orderDate,
			firstEmail: firstEmailAt
		})
		.from(orders)
		.innerJoin(orderVendors, eq(orders.vendorId, orderVendors.id))
		.where(recent)
		.orderBy(asc(orders.createdAt), asc(orders.id));
	const items = await db
		.select({
			orderId: orderItems.orderId,
			name: orderItems.name,
			sku: orderItems.sku,
			qty: orderItems.qty
		})
		.from(orderItems)
		.innerJoin(orders, eq(orderItems.orderId, orders.id))
		.where(recent)
		.orderBy(asc(orderItems.position));
	const itemsOf = groupBy(items, (i) => i.orderId);
	const dated = rows
		.map(({ firstEmail, date, ...order }) => ({ ...order, date: orderDay(date, firstEmail) }))
		.sort((a, b) => newestFirst(b.date, a.date));
	return dated.map((order) => ({
		...order,
		lines: (itemsOf.get(order.id) ?? []).map(({ name, sku, qty }) => ({
			key: itemKey({ sku, name }),
			name,
			sku,
			qty
		}))
	}));
}
