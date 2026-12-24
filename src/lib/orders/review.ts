import { formatCents, parseMoney } from "./format";
import { checkTotal } from "./totals";
import type { EmailStatus, Reading } from "./types";

export const EMAIL_BADGES: Record<EmailStatus, string> = {
	New: "text-bg-secondary",
	"Needs review": "text-bg-warning",
	"Couldn’t read": "text-bg-danger",
	Read: "text-bg-primary",
	Corrected: "text-bg-info",
	Reviewed: "text-bg-info",
	"Not an order": "text-bg-secondary"
};

/** What an email can end as, in the order the filter offers them. */
export const DONE_STATUSES = [
	"Read",
	"Corrected",
	"Reviewed",
	"Not an order"
] as const satisfies EmailStatus[];
export type DoneStatus = (typeof DONE_STATUSES)[number];

export const TYPE_LABELS: Record<Reading["type"], string> = {
	order: "An order or receipt",
	shipping: "A shipping update",
	none: "Not about an order"
};

export type DraftItem = { name: string; sku: string; qty: string; each: string; flag: string };
/** A reading as it is typed in the form: every value is text until it is saved. */
export type Draft = {
	type: Reading["type"];
	vendor: string;
	orderNumber: string;
	poNumber: string;
	orderDate: string;
	items: DraftItem[];
	shipping: string;
	tax: string;
	discount: string;
	total: string;
	parcels: Reading["parcels"];
	delivered: boolean;
};

export const blankItem = (qty = ""): DraftItem => ({ name: "", sku: "", qty, each: "", flag: "" });
export const blankParcel = () => ({ carrier: "", trackingNumber: "" });
export const blankDraft = (): Draft => ({
	type: "order",
	vendor: "",
	orderNumber: "",
	poNumber: "",
	orderDate: "",
	items: [blankItem()],
	shipping: "",
	tax: "",
	discount: "",
	total: "",
	parcels: [],
	delivered: false
});

/** Cents as typed: "14.50", or "0.1234" for a price below a cent. */
const moneyText = (cents: number | null): string => {
	if (cents === null) return "";
	const exact = String(Number((cents / 100).toFixed(6)));
	return /\.\d{3,}$/.test(exact) ? exact : (cents / 100).toFixed(2);
};

export const toDraft = (reading: Reading): Draft => ({
	type: reading.type,
	vendor: reading.vendor,
	orderNumber: reading.orderNumber,
	poNumber: reading.poNumber ?? "",
	orderDate: reading.orderDate ?? "",
	items: reading.items.map((i) => ({
		name: i.name,
		sku: i.sku,
		qty: i.qty === null ? "" : String(i.qty),
		each: moneyText(i.unitCents),
		flag: i.flag
	})),
	shipping: moneyText(reading.shippingCents),
	tax: moneyText(reading.taxCents),
	discount: moneyText(reading.discountCents),
	total: moneyText(reading.totalCents),
	parcels: reading.parcels.map((p) => ({ ...p })),
	delivered: reading.delivered
});

/** Without the fields the form hides for this type, which say nothing about the order. */
export const visibleDraft = (draft: Draft): Draft => {
	const { items, shipping, tax, discount, total } = { ...blankDraft(), items: [] };
	if (draft.type === "order") return draft;
	const { type, vendor, orderNumber, poNumber, orderDate, parcels, delivered } = draft;
	const noMoney = { items, shipping, tax, discount, total };
	return type === "shipping"
		? { type, vendor, orderNumber, poNumber, orderDate, ...noMoney, parcels, delivered }
		: { ...blankDraft(), ...noMoney, type };
};

/** Whether what was typed so far adds up to the receipt total, in words. */
export const draftTotal = (draft: Draft): { matches: boolean; text: string } => {
	const { sum, total, matches } = checkTotal({
		items: draft.items.map((i) => ({
			name: i.name,
			sku: i.sku,
			qty: /^\d+$/.test(i.qty.trim()) ? Number(i.qty) : 0,
			unitCents: parseMoney(i.each),
			flag: ""
		})),
		shippingCents: parseMoney(draft.shipping),
		taxCents: parseMoney(draft.tax),
		discountCents: parseMoney(draft.discount),
		totalCents: parseMoney(draft.total)
	});
	if (total === null) {
		return { matches, text: "Enter the receipt total to check the items against it." };
	}
	if (matches) return { matches, text: `Adds up to the receipt total, ${formatCents(total)}.` };
	return {
		matches,
		text: `Adds up to ${formatCents(sum)}, but the receipt total is ${formatCents(total)}. That’s off by ${formatCents(Math.abs(total - sum))}.`
	};
};
