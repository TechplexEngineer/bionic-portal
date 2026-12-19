import { and, asc, eq, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbInstance } from "$lib/server/db";
import { orderParcels, orders } from "$lib/server/db/schema";
import { localDate } from "$lib/orders/format";
import { compactKey } from "$lib/orders/text";
import { onOrAfter } from "./orderDay";

const API = "https://api.easypost.com/v2/trackers";
const TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 5;
const REGISTER_WINDOW_DAYS = 45;
/** Nothing more will happen to these: delivered, going back, lost or called off. */
const FINISHED = ["delivered", "return_to_sender", "failure", "cancelled"];
const SIGNATURE_PREFIX = "hmac-sha256-hex=";

type Fetch = typeof fetch;

/** The message never carries response text. */
export class EasyPostError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EasyPostError";
	}
}

const text = z.string().nullish();

// The payload comes from outside, so every field we use is checked.
const trackerSchema = z.object({
	id: z.string().min(1),
	tracking_code: z.string().min(1),
	carrier: text,
	status: z.string().min(1),
	est_delivery_date: text,
	carrier_detail: z.object({ est_delivery_date_local: text }).nullish(),
	tracking_details: z
		.array(z.object({ status: text, datetime: text }))
		.nullish()
		.transform((v) => v ?? []),
	public_url: text,
	updated_at: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "not a date")
});

export type Tracker = z.infer<typeof trackerSchema>;

export const parseTracker = (value: unknown): Tracker | null => {
	const parsed = trackerSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

const CARRIERS: Record<string, string> = {
	ups: "UPS",
	fedex: "FedEx",
	usps: "USPS",
	dhl: "DHLExpress"
};

const authHeader = (apiKey: string) => `Basic ${btoa(`${apiKey}:`)}`;

async function readTracker(res: Response): Promise<Tracker> {
	if (!res.ok) throw new EasyPostError(`EasyPost answered ${res.status}.`);
	const tracker = parseTracker(await res.json().catch(() => null));
	if (!tracker) throw new EasyPostError("EasyPost sent a tracker we could not read.");
	return tracker;
}

export async function createTracker(
	fetchFn: Fetch,
	apiKey: string,
	p: { trackingNumber: string; carrier?: string | null }
): Promise<Tracker> {
	const carrier = CARRIERS[(p.carrier ?? "").trim().toLowerCase()];
	const res = await fetchFn(API, {
		method: "POST",
		headers: { Authorization: authHeader(apiKey), "Content-Type": "application/json" },
		body: JSON.stringify({
			tracker: { tracking_code: p.trackingNumber, ...(carrier ? { carrier } : {}) }
		}),
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	return readTracker(res);
}

export async function getTracker(fetchFn: Fetch, apiKey: string, id: string): Promise<Tracker> {
	const res = await fetchFn(`${API}/${encodeURIComponent(id)}`, {
		headers: { Authorization: authHeader(apiKey) },
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	return readTracker(res);
}

const hex = (bytes: ArrayBuffer): string =>
	[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** `X-Hmac-Signature` is `hmac-sha256-hex=` plus the hex HMAC-SHA256 of the raw body. */
export async function verifySignature(
	rawBody: string,
	header: string | null,
	secret: string
): Promise<boolean> {
	if (!header || !secret) return false;
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret.normalize("NFKD")),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const expected =
		SIGNATURE_PREFIX + hex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
	if (header.length !== expected.length) return false;
	let diff = 0;
	for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
	return diff === 0;
}

const DAY = /^\d{4}-\d{2}-\d{2}/;

/** EasyPost sends midnight UTC for a date with no time; that date is the day, not New York's evening before. */
function estimatedDay(tracker: Tracker): string | null {
	const local = tracker.carrier_detail?.est_delivery_date_local;
	if (local && DAY.test(local)) return local.slice(0, 10);
	const iso = tracker.est_delivery_date;
	if (!iso || Number.isNaN(Date.parse(iso))) return null;
	return /T00:00:00(\.0+)?(Z|\+00:00)?$/.test(iso) && DAY.test(iso)
		? iso.slice(0, 10)
		: localDate(new Date(iso));
}

function deliveredDay(tracker: Tracker): string | null {
	let last: number | null = null;
	for (const d of tracker.tracking_details) {
		if (d.status !== "delivered" || !d.datetime) continue;
		const t = Date.parse(d.datetime);
		if (!Number.isNaN(t) && (last === null || t > last)) last = t;
	}
	return last === null ? null : localDate(new Date(last));
}

/**
 * Applies one tracker to every parcel with its id or tracking number, then recomputes those
 * orders. Returns how many parcels changed.
 */
export async function saveTracker(db: DbInstance, tracker: Tracker): Promise<number> {
	const updatedAt = new Date(tracker.updated_at);
	const isDelivered = tracker.status === "delivered";
	const reopens = tracker.status === "return_to_sender" || tracker.status === "failure";
	const delivered = isDelivered ? (deliveredDay(tracker) ?? localDate(updatedAt)) : null;

	const parcels = await db
		.select({
			id: orderParcels.id,
			orderId: orderParcels.orderId,
			carrier: orderParcels.carrier,
			carrierUpdatedAt: orderParcels.carrierUpdatedAt
		})
		.from(orderParcels)
		.where(
			or(
				eq(orderParcels.easypostId, tracker.id),
				eq(orderParcels.trackingKey, compactKey(tracker.tracking_code))
			)
		);

	/** Whether the first news of one of the order's parcels says that it is still on its way. */
	const changedOrders = new Map<string, boolean>();
	let changed = 0;
	for (const parcel of parcels) {
		const rows = await db
			.update(orderParcels)
			.set({
				easypostId: tracker.id,
				carrier: parcel.carrier || tracker.carrier || "",
				publicUrl: tracker.public_url ?? null,
				status: tracker.status,
				estDelivery: estimatedDay(tracker),
				deliveredOn: delivered,
				carrierUpdatedAt: updatedAt
			})
			.where(
				and(
					eq(orderParcels.id, parcel.id),
					or(
						sql`${orderParcels.carrierUpdatedAt} is null`,
						sql`${orderParcels.carrierUpdatedAt} <= ${updatedAt.getTime()}`
					),
					reopens ? undefined : ne(orderParcels.status, "delivered")
				)
			)
			.returning({ id: orderParcels.id });
		if (rows.length > 0) {
			changed++;
			const isNew = parcel.carrierUpdatedAt === null && !isDelivered;
			changedOrders.set(parcel.orderId, isNew || (changedOrders.get(parcel.orderId) ?? false));
		}
	}

	for (const [orderId, isNew] of changedOrders) await recomputeOrder(db, orderId, isNew);
	return changed;
}

/**
 * Delivered when every parcel is, otherwise at least Shipped. Only a new parcel moves an order
 * back; news about one that was already delivered never does.
 */
async function recomputeOrder(db: DbInstance, orderId: string, isNew: boolean): Promise<void> {
	// Again when an email changed the order in between, as it may have brought another parcel.
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const [order] = await db
			.select({ status: orders.status, arrivedBy: orders.arrivedBy, version: orders.version })
			.from(orders)
			.where(eq(orders.id, orderId));
		if (!order || order.arrivedBy) return;
		const parcels = await db
			.select({ status: orderParcels.status })
			.from(orderParcels)
			.where(eq(orderParcels.orderId, orderId));
		if (parcels.length === 0) return;

		const next = parcels.every((p) => p.status === "delivered")
			? "Delivered"
			: order.status === "Placed" || isNew
				? "Shipped"
				: order.status;
		if (next === order.status) return;
		const changed = await db
			.update(orders)
			.set({ status: next, updatedAt: new Date(), version: order.version + 1 })
			.where(and(eq(orders.id, orderId), eq(orders.version, order.version)))
			.returning({ id: orders.id });
		if (changed.length) return;
	}
	throw new Error("The order kept changing.");
}

const cutoffDay = (today: string, days: number): string => {
	const [y, m, d] = today.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
};

/** Registers new tracking numbers with EasyPost. One failure counts an attempt and never stops the rest. */
export async function registerParcels(
	db: DbInstance,
	fetchFn: Fetch,
	apiKey: string,
	today: string,
	limit = 10
): Promise<{ registered: number; failed: number }> {
	const waiting = await db
		.select({
			id: orderParcels.id,
			carrier: orderParcels.carrier,
			trackingNumber: orderParcels.trackingNumber
		})
		.from(orderParcels)
		.innerJoin(orders, eq(orders.id, orderParcels.orderId))
		.where(
			and(
				sql`${orderParcels.easypostId} is null`,
				ne(orderParcels.status, "delivered"),
				lt(orderParcels.registerAttempts, MAX_ATTEMPTS),
				onOrAfter(cutoffDay(today, REGISTER_WINDOW_DAYS))
			)
		)
		.orderBy(asc(orderParcels.createdAt))
		.limit(limit);

	let registered = 0;
	let failed = 0;
	for (const parcel of waiting) {
		try {
			const tracker = await createTracker(fetchFn, apiKey, {
				trackingNumber: parcel.trackingNumber,
				carrier: parcel.carrier
			});
			await db
				.update(orderParcels)
				.set({ easypostId: tracker.id })
				.where(eq(orderParcels.id, parcel.id));
			await saveTracker(db, tracker);
			registered++;
		} catch (e) {
			failed++;
			console.error("EasyPost registration failed.", e instanceof Error ? e.name : "error");
			await db
				.update(orderParcels)
				.set({ registerAttempts: sql`${orderParcels.registerAttempts} + 1` })
				.where(eq(orderParcels.id, parcel.id));
		}
	}
	return { registered, failed };
}

/** Asks EasyPost about parcels still on their way, the longest unchecked first. */
export async function refreshParcels(
	db: DbInstance,
	fetchFn: Fetch,
	apiKey: string,
	limit = 20
): Promise<{ refreshed: number; failed: number }> {
	const rows = await db
		.select({ easypostId: orderParcels.easypostId })
		.from(orderParcels)
		.innerJoin(orders, eq(orders.id, orderParcels.orderId))
		.where(
			and(
				sql`${orderParcels.easypostId} is not null`,
				notInArray(orderParcels.status, FINISHED),
				isNull(orders.arrivedBy)
			)
		)
		.orderBy(asc(orderParcels.carrierUpdatedAt))
		.limit(limit);
	const ids = [...new Set(rows.map((r) => r.easypostId!))];

	let refreshed = 0;
	let failed = 0;
	for (const id of ids) {
		try {
			await saveTracker(db, await getTracker(fetchFn, apiKey, id));
			refreshed++;
		} catch (e) {
			failed++;
			console.error("EasyPost refresh failed.", e instanceof Error ? e.name : "error");
		}
	}
	return { refreshed, failed };
}
