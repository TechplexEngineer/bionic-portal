import { z } from "zod/v4";
import { parseMoney } from "$lib/orders/format";
import { leadingCount, packSizes, vendorNumbers } from "$lib/orders/text";
import { checkTotal } from "$lib/orders/totals";
import type { Reading, ReadingItem } from "$lib/orders/types";
import { buildMessages, READING_SCHEMA, type PromptInput } from "./prompt";

export const MODELS = [
	"@cf/google/gemma-4-26b-a4b-it",
	"@cf/meta/llama-3.3-70b-instruct-fp8-fast"
] as const;

/** The parts of the Workers AI binding used here, so tests can pass a fake. */
export type ReaderAi = {
	run(model: string, input: any): Promise<any>;
	toMarkdown(input: { name: string; blob: Blob }): Promise<{
		format: string;
		data?: string;
		error?: string;
	}>;
};

export type ReadResult =
	| { ok: true; readings: Reading[] }
	| { ok: false; kind: "unreadable" | "temporary" | "quota"; message: string };

/** True when Workers AI refused because a limit or its capacity was reached, not because of the input. */
export const isQuotaError = (e: unknown): boolean =>
	/\b(429|3036|3040|4006)\b|allocation|capacity|quota|rate.?limit|too many requests/i.test(
		e instanceof Error ? e.message : String(e)
	);

/**
 * The text of a PDF, or null when it has no real text (only headings and metadata), such as a scan.
 * Throws when the PDF could not be converted.
 */
export const pdfToText = async (
	ai: Pick<ReaderAi, "toMarkdown">,
	file: { name: string; bytes: Uint8Array | ArrayBuffer }
): Promise<string | null> => {
	const blob = new Blob([file.bytes as BlobPart], { type: "application/pdf" });
	const result = await ai.toMarkdown({ name: file.name, blob });
	if (!result || result.format === "error" || typeof result.data !== "string") {
		throw new Error(result?.error || "The PDF could not be converted.");
	}
	let inMetadata = false;
	const kept: string[] = [];
	for (const line of result.data.split(/\r?\n/)) {
		const heading = line.match(/^\s*#{1,6}\s*(.*)$/);
		if (heading) {
			inMetadata = /metadata/i.test(heading[1]);
			continue;
		}
		if (!inMetadata && line.trim()) kept.push(line.trim());
	}
	const text = kept.join("\n");
	return /[\p{L}\p{N}]/u.test(text) ? result.data.trim() : null;
};

const loose = z
	.union([z.string(), z.number(), z.null()])
	.optional()
	.transform((v) => (v == null ? "" : String(v)));

const answerSchema = z.object({
	orders: z.array(
		z.object({
			kind: z.enum(["order", "shipping"]),
			vendor: loose,
			order_number: loose,
			po_number: loose,
			order_date: loose,
			items: z
				.array(
					z.object({
						name: loose,
						sku: loose,
						quantity: loose,
						unit_price: loose,
						line_total: loose,
						unclear: loose
					})
				)
				.optional()
				.default([]),
			shipping: loose,
			tax: loose,
			discount: loose,
			total: loose,
			parcels: z
				.array(z.object({ carrier: loose, tracking_number: loose }))
				.optional()
				.default([]),
			delivered: z.boolean().optional().default(false)
		})
	)
});

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const validDate = (y: number, m: number, d: number): string | null => {
	if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
	const dt = new Date(Date.UTC(y, m - 1, d));
	if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
	return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** A printed date to YYYY-MM-DD. Null when it has no year or is not a real day. */
const toDate = (s: string): string | null => {
	const t = s.trim();
	let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/);
	if (m) return validDate(+m[1], +m[2], +m[3]);
	m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (m) return validDate(+m[3], +m[1], +m[2]);
	m = t.match(/^(?:[A-Za-z]+,?\s+)?([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
	if (m) return validDate(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]);
	m = t.match(
		/^(?:[A-Za-z]+,?\s+)?(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,})\.?,?[\s-]+(\d{4})/
	);
	if (m) return validDate(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
	return null;
};

const toQty = (s: string): number | null => {
	const t = s
		.trim()
		.replace(/^(?:qty|quantity)\b\.?\s*:?\s*/i, "")
		.replace(/^x\s*|\s*x$/i, "")
		.replace(/\s*(ea|each|pcs?|pieces?|units?)\.?$/i, "")
		.replace(/,/g, "")
		.replace(/\.0+$/, "");
	if (!/^\d+$/.test(t)) return null;
	const n = Number(t);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const money = (s: string): number | null => {
	if (/^\s*free\s*$/i.test(s)) return 0;
	return s.trim() ? parseMoney(s) : null;
};

/** "-$5.00; -$2.50" when an order has several. One that can't be read makes the sum unknown. */
const toDiscount = (s: string): number | null => {
	const amounts = s.split(";").filter((part) => part.trim());
	let sum = 0;
	for (const amount of amounts) {
		const cents = money(amount);
		if (cents == null) return null;
		sum += cents;
	}
	return amounts.length ? Math.abs(sum) : null;
};

const MAYBE_PACK =
	"The quantity may be the number of pieces in the pack. Check it against the email.";

const MAYBE_NAME =
	"The quantity may be a number from the product’s name. Check it against the email.";
const OTHER_COUNT =
	"The name starts with a different count than the quantity. Check it against the email.";

/** An item with its prices as printed, to settle what they mean once the whole order is read. */
type Line = {
	item: ReadingItem;
	printedCents: number | null;
	lineCents: number | null;
	/** The email printed no quantity, rather than one that can't be read. */
	noQty: boolean;
};

/**
 * Settles what the email leaves open, but only when the order then adds up to its printed total to
 * the cent. Returns the lines whose price was the whole line's, as their quantity proves nothing.
 */
const settleByTotal = (reading: Reading, lines: Line[]): Line[] => {
	/** Uses these changes when the order adds up with them. */
	const fits = (changes: { line: Line; qty: number; unitCents: number }[]): boolean => {
		if (!changes.length || !reading.totalCents) return false;
		const items = reading.items.map((item) => {
			const change = changes.find((c) => c.line.item === item);
			return change ? { ...item, qty: change.qty, unitCents: change.unitCents } : item;
		});
		if (items.some((i) => i.unitCents === null)) return false;
		if (!checkTotal({ ...reading, items }).matches) return false;
		for (const { line, qty, unitCents } of changes) Object.assign(line.item, { qty, unitCents });
		return true;
	};

	// Without a printed quantity it is one, unless that would leave the total unexplained.
	const single = lines.filter((l) => l.noQty);
	const priced = single.flatMap((line) => {
		const unitCents = line.printedCents ?? line.lineCents;
		return unitCents ? [{ line, qty: 1, unitCents }] : [];
	});
	if (priced.length === single.length) fits(priced);

	if (reading.totalCents === null || checkTotal(reading).matches) return [];
	const several = lines.flatMap((line) => {
		const { printedCents, lineCents, item } = line;
		const only = printedCents ?? lineCents;
		const isOne = printedCents === null || lineCents === null || printedCents === lineCents;
		return only && isOne && item.qty !== null && item.qty > 1
			? [{ line, qty: item.qty, unitCents: only }]
			: [];
	});
	const whole = several.map((c) => ({
		...c,
		unitCents: Number((c.unitCents / c.qty).toFixed(4))
	}));
	if (fits(whole)) return whole.map((c) => c.line);
	fits(several);
	return [];
};

const toReadings = (answer: z.infer<typeof answerSchema>, from: string): Reading[] => {
	const readings: Reading[] = [];
	for (const o of answer.orders) {
		const items: ReadingItem[] = [];
		const lines: Line[] = [];
		for (const i of o.items) {
			const printedQty = toQty(i.quantity);
			const noQty = !i.quantity.trim();
			const count = leadingCount(i.name);
			const isCounted = count !== null && (noQty || count.qty === printedQty);
			const qty = isCounted ? count.qty : printedQty;
			const printedCents = money(i.unit_price.replace(/\s*\/?\s*(ea|each)\.?\s*$/i, ""));
			const lineCents = money(i.line_total);
			let unitCents = printedCents;
			if (unitCents == null && qty != null && lineCents != null) {
				unitCents = Number((lineCents / qty).toFixed(4));
			}
			const item = {
				name: (isCounted ? count.name : i.name.trim()).slice(0, 300),
				sku: i.sku.trim().slice(0, 100),
				qty,
				unitCents,
				flag: i.unclear.trim() || (count && !isCounted ? OTHER_COUNT : "")
			};
			if (!item.name && !item.sku) continue;
			items.push(item);
			lines.push({ item, printedCents, lineCents, noQty: noQty && !isCounted });
		}
		const parcels = o.parcels
			.map((p) => ({
				carrier: p.carrier.trim().slice(0, 100),
				trackingNumber: p.tracking_number.trim().slice(0, 100)
			}))
			.filter((p) => p.trackingNumber);
		const reading: Reading = {
			type: o.kind,
			vendor: o.vendor.trim().slice(0, 100),
			...vendorNumbers(
				`${o.vendor} ${from}`,
				o.order_number.trim().slice(0, 100),
				o.po_number.trim().slice(0, 100)
			),
			orderDate: toDate(o.order_date),
			items,
			shippingCents: money(o.shipping),
			taxCents: money(o.tax),
			discountCents: toDiscount(o.discount),
			totalCents: money(o.total),
			parcels,
			delivered: o.delivered
		};
		const wholeLines = settleByTotal(reading, lines);
		const addsUp = checkTotal(reading).matches;
		for (const line of lines) {
			const { item, printedCents, lineCents } = line;
			if (item.qty === null) continue;
			const isWhole = wholeLines.includes(line);
			// A price worked out from the line total adds up with any quantity, so it proves nothing.
			const isProven =
				!isWhole &&
				printedCents !== null &&
				(addsUp || (lineCents !== null && Math.round(printedCents * item.qty) === lineCents));
			if (isProven) continue;
			if (packSizes(item.name).includes(item.qty)) item.flag ||= MAYBE_PACK;
			else if (isWhole && new RegExp(`\\b${item.qty}\\b`).test(item.name)) item.flag ||= MAYBE_NAME;
		}
		const empty =
			!reading.orderNumber &&
			!reading.poNumber &&
			!items.length &&
			!parcels.length &&
			reading.totalCents == null &&
			!reading.vendor;
		if (!empty) readings.push(reading);
	}
	return readings.length ? readings : [noneReading()];
};

const noneReading = (): Reading => ({
	type: "none",
	vendor: "",
	orderNumber: "",
	orderDate: null,
	items: [],
	shippingCents: null,
	taxCents: null,
	discountCents: null,
	totalCents: null,
	parcels: [],
	delivered: false
});

const parseJsonText = (s: string): unknown => {
	const t = s.trim();
	const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	const inner = fence ? fence[1] : t;
	try {
		return JSON.parse(inner);
	} catch {
		const a = inner.indexOf("{");
		const b = inner.lastIndexOf("}");
		if (a < 0 || b <= a) return undefined;
		try {
			return JSON.parse(inner.slice(a, b + 1));
		} catch {
			return undefined;
		}
	}
};

/** The model's answer from any of the reply shapes, as parsed JSON (or undefined). */
const extractPayload = (reply: any): unknown => {
	if (reply?.choices?.[0]?.finish_reason === "length") return undefined; // cut off
	const raw = reply?.response ?? reply?.choices?.[0]?.message?.content;
	if (typeof raw === "string") return parseJsonText(raw);
	return raw ?? undefined;
};

type Messages = ReturnType<typeof buildMessages>;

const llamaRequest = (messages: Messages) => ({
	messages,
	response_format: { type: "json_schema", json_schema: READING_SCHEMA },
	max_tokens: 8192,
	temperature: 0
});

const gemmaRequest = (messages: Messages) => ({
	messages,
	response_format: {
		type: "json_schema",
		json_schema: { name: "orders", schema: READING_SCHEMA, strict: true }
	},
	max_completion_tokens: 8192,
	chat_template_kwargs: { enable_thinking: false },
	temperature: 0
});

/** Each model family takes its own request shape; an unknown override model gets the Gemma one. */
const buildRequest = (model: string, messages: Messages) =>
	/llama/i.test(model) ? llamaRequest(messages) : gemmaRequest(messages);

const JSON_MODE = /JSON Mode couldn't be met/i;

export const readEmail = async (
	ai: Pick<ReaderAi, "run">,
	input: PromptInput,
	options: { model?: string } = {}
): Promise<ReadResult> => {
	const models = [...new Set([options.model || MODELS[0], MODELS[1]])];
	const messages = buildMessages(input);
	const threw: string[] = [];
	for (const model of models) {
		let reply: unknown;
		try {
			reply = await ai.run(model, buildRequest(model, messages));
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (!JSON_MODE.test(message)) threw.push(message);
			continue;
		}
		const parsed = answerSchema.safeParse(extractPayload(reply));
		if (parsed.success) {
			const { type } = input;
			const readings = toReadings(parsed.data, input.from);
			return {
				ok: true,
				readings: type ? readings.map((r) => (r.type === "none" ? r : { ...r, type })) : readings
			};
		}
	}
	// A thrown quota, network or timeout error is worth another try on a later sync.
	// It is the AI's limit, not this email, only when no model got as far as answering.
	if (threw.length === models.length && threw.some(isQuotaError)) {
		return { ok: false, kind: "quota", message: "The AI has reached its usage limit." };
	}
	return threw.length
		? { ok: false, kind: "temporary", message: `The AI could not be reached: ${threw.at(-1)}` }
		: { ok: false, kind: "unreadable", message: "The AI's answer could not be used." };
};
