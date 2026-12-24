import { z } from "zod/v4";
import { parseMoney } from "$lib/orders/format";
import { visibleDraft, type Draft } from "$lib/orders/review";
import { compactKey, withoutShipment } from "$lib/orders/text";
import type { Reading } from "$lib/orders/types";
import type { Confirmed } from "./apply";

const MAX_CENTS = 100_000_000;

const line = (label: string, max: number) =>
	z.string().trim().max(max, `${label} can have at most ${max} characters.`);

const money = (label: string, { fractions = false } = {}) =>
	z
		.string()
		.trim()
		.transform((text, ctx) => {
			if (!text) return null;
			const cents = parseMoney(text);
			if (
				cents === null ||
				Math.abs(cents) > MAX_CENTS ||
				!(fractions || Number.isInteger(cents))
			) {
				ctx.addIssue({ code: "custom", message: `${label} must be an amount like 14.50.` });
				return z.NEVER;
			}
			return cents;
		});

const isRealDate = (text: string) => {
	if (!/^20\d\d-\d\d-\d\d$/.test(text)) return false;
	const date = new Date(`${text}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
};

const itemSchema = z
	.object({
		name: line("The name", 300),
		sku: line("The part number", 100),
		qty: z
			.string()
			.trim()
			.refine(
				(text) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 9999,
				"The quantity must be a whole number from 1 to 9999."
			)
			.transform(Number),
		each: money("The price", { fractions: true })
	})
	.refine((i) => i.name || i.sku, "Enter its name.");
const parcelSchema = z
	.object({
		carrier: line("The carrier", 100),
		trackingNumber: line("The tracking number", 100)
	})
	.refine((p) => compactKey(p.trackingNumber), "Enter the tracking number.");

/** Checks the rows that were filled in, and says which row a problem is in. */
const rows = <T, Row>(
	what: string,
	given: T[],
	schema: z.ZodType<Row>,
	isBlank: (row: T) => boolean
): Row[] =>
	given.flatMap((row, n) => {
		if (isBlank(row)) return [];
		const parsed = schema.safeParse(row);
		if (!parsed.success) throw new Problem(`${what} ${n + 1}: ${parsed.error.issues[0].message}`);
		return [parsed.data];
	});

/** Something the admin can fix. */
class Problem extends Error {}

const headSchema = z.object({
	vendor: line("The vendor", 100),
	orderNumber: line("The order number", 100),
	poNumber: line("The PO number", 100),
	orderDate: z
		.string()
		.refine((text) => !text || isRealDate(text), "The order date isn’t a real date."),
	shipping: money("Shipping"),
	tax: money("Tax"),
	discount: money("The discount"),
	total: money("The receipt total")
});

const text = z.string().max(2000);
const postedSchema = z
	.array(
		z.object({
			type: z.enum(["order", "shipping", "none"]),
			vendor: text,
			orderNumber: text,
			/** Missing from a page opened before this field was added. */
			poNumber: text.default(""),
			orderDate: text,
			items: z
				.array(
					z.object({
						name: text,
						sku: text,
						qty: text,
						each: text,
						flag: z.unknown().transform(() => "")
					})
				)
				.max(300),
			shipping: text,
			tax: text,
			discount: text,
			total: text,
			parcels: z.array(z.object({ carrier: text, trackingNumber: text })).max(50),
			delivered: z.boolean()
		})
	)
	.min(1)
	.max(20);

function toReading(posted: Draft): Reading {
	const draft = visibleDraft(posted);
	const head = headSchema.safeParse(draft);
	if (!head.success) throw new Problem(head.error.issues[0].message);
	const { vendor, orderNumber, poNumber, orderDate, shipping, tax, discount, total } = head.data;
	const items = rows(
		"Item",
		draft.items,
		itemSchema,
		(i) => !(i.name + i.sku + i.each).trim() && ["", "1"].includes(i.qty.trim())
	).map(({ each, ...item }) => ({ ...item, unitCents: each, flag: "" }));
	const parcels = rows(
		"Parcel",
		draft.parcels,
		parcelSchema,
		(p) => !(p.carrier + p.trackingNumber).trim()
	);
	if (draft.type === "order" && !items.length && !orderNumber && !poNumber && total === null) {
		throw new Problem("Enter the items, or choose “Not about an order”.");
	}
	return {
		type: draft.type,
		vendor,
		orderNumber: withoutShipment(vendor, orderNumber),
		poNumber: poNumber || null,
		orderDate: orderDate || null,
		items,
		shippingCents: shipping,
		taxCents: tax,
		discountCents: discount === null ? null : Math.abs(discount),
		totalCents: total,
		parcels,
		delivered: draft.delivered
	};
}

const json = (value: FormDataEntryValue | null): unknown => {
	try {
		return JSON.parse(String(value ?? ""));
	} catch {
		return undefined;
	}
};

const confirmedSchema = z
	.array(z.object({ orderId: z.string().min(1).max(100), version: z.int().min(0) }))
	.max(50);

/** The version of the email and the order differences the admin was shown; null when malformed. */
export function parseShown(form: FormData): { version: number; confirmed: Confirmed[] } | null {
	const version = z.coerce.number().int().min(1).safeParse(form.get("version"));
	const confirmed = confirmedSchema.safeParse(json(form.get("confirmed") || "[]"));
	if (!version.success || !confirmed.success) return null;
	return { version: version.data, confirmed: confirmed.data };
}

export function parseReadings(
	form: FormData
): { readings: Reading[]; problem?: undefined } | { problem: string } {
	const posted = postedSchema.safeParse(json(form.get("readings")));
	if (!posted.success) return { problem: "Some of these details are too long or missing." };
	const readings: Reading[] = [];
	for (const [n, draft] of posted.data.entries()) {
		try {
			readings.push(toReading(draft));
		} catch (e) {
			if (!(e instanceof Problem)) throw e;
			const where = posted.data.length > 1 ? `Order ${n + 1}, ` : "";
			const problem = where ? e.message.charAt(0).toLowerCase() + e.message.slice(1) : e.message;
			return { problem: where + problem };
		}
	}
	const real = readings.filter((r) => r.type !== "none");
	return { readings: real.length ? real : readings.slice(0, 1) };
}
