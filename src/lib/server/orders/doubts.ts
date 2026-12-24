import type { DbInstance } from "$lib/server/db";
import { changedKinds, compareReading, type OrderSnapshot } from "$lib/orders/compare";
import { formatCents, shortDate } from "$lib/orders/format";
import { isSameVendor, listed, orderKey } from "$lib/orders/text";
import { checkTotal } from "$lib/orders/totals";
import type { Reading } from "$lib/orders/types";
import { isFarApart } from "./orderDay";
import {
	findOrder,
	ordersWithPo,
	UNKNOWN_VENDOR,
	vendorNameKey,
	vendorOf,
	type OrderWithParts,
	type Vendor
} from "./store";
import { cleanNumber, hasNumber, orderName } from "./wording";

export type Doubt = {
	status: "Needs review" | "Couldn’t read";
	reason: string;
	result: string;
};

const review = (reason: string, result: string): Doubt => ({
	status: "Needs review",
	reason,
	result
});

function readingDoubt(reading: Reading): Doubt | null {
	const isOrder = reading.type === "order";
	if (isOrder && reading.items.length && reading.totalCents !== null) {
		const { sum, matches } = checkTotal(reading);
		if (!matches) {
			return review(
				"The items, shipping and tax don’t add up to the receipt total. Check the quantities against the PDF.",
				`Total is off by ${formatCents(Math.abs(reading.totalCents - sum))}`
			);
		}
	}
	// A shipping update can do without a vendor when its order is found.
	if (isOrder && !vendorOf(reading)) {
		return review("The app couldn’t tell which vendor this is from.", "No vendor found");
	}
	if (isOrder && !hasNumber(reading.orderNumber) && !hasNumber(reading.poNumber ?? null)) {
		return review(
			"This email has no order number. Check it, then save it as its own order.",
			"No order number found"
		);
	}
	return null;
}

/**
 * A known sender fills in the vendor's name where it is missing or only written differently, so one
 * vendor read under two names doesn't make two orders. Any other name is a doubt, since a shop system
 * can send for several vendors, unless an admin said that this sender decides.
 */
export function settleVendor(
	readings: Reading[],
	sender: Pick<Vendor, "name" | "nameKey" | "senderDecides"> | null,
	vendors: Pick<Vendor, "name" | "nameKey">[]
): { readings: Reading[]; doubt: Doubt | null } {
	const unknown = vendorNameKey(UNKNOWN_VENDOR);
	if (!sender || sender.nameKey === unknown || !vendorOf({ vendor: sender.name })) {
		return { readings, doubt: null };
	}
	let doubt: Doubt | null = null;
	const settled = readings.map((reading) => {
		if (reading.type === "none") return reading;
		if (sender.senderDecides) return { ...reading, vendor: sender.name };
		const name = vendorOf(reading);
		const key = vendorNameKey(name);
		const known = vendors.find((v) => v.nameKey === key && v.nameKey !== sender.nameKey);
		if (!name || key === unknown || (!known && isSameVendor(name, sender.name))) {
			return { ...reading, vendor: sender.name };
		}
		doubt ??= review(
			`This email comes from ${sender.name}, but it names ${known?.name ?? name} as the vendor. Check the vendor, then save. If emails from this sender are always ${sender.name} orders, an admin can turn that on for ${sender.name} under Vendors.`,
			"Vendor not clear"
		);
		return reading;
	});
	return { readings: settled, doubt };
}

function itemDoubt(reading: Reading): Doubt | null {
	if (reading.type !== "order") return null;
	if (!reading.items.length) {
		return review("The app found no items in this order. Enter them by hand.", "No items found");
	}
	if (reading.items.some((i) => i.qty === null || i.flag.trim())) {
		return review(
			"Some details weren’t clear. Check the marked items.",
			"Some details weren’t clear"
		);
	}
	return null;
}

/** A shipping update that can't start an order: it lacks a number, or a vendor other than a carrier. */
export const needsOrder = (reading: Reading) =>
	reading.type === "shipping" && (!hasNumber(reading.orderNumber) || !vendorOf(reading));
export const NO_ORDER = review(
	"This shipping update doesn’t say which order it is for. Enter the order number.",
	"No matching order"
);

/** Held when an email says something else than the order (or an earlier reading of it) does. */
export function disagreement(known: OrderSnapshot, reading: Reading, vendor: string): Doubt | null {
	const changes = compareReading(known, reading);
	if (!changes.length) return null;
	const number = cleanNumber(known.orderNumber ?? "");
	return review(
		`This email disagrees with what we already have for ${number ? `order ${number}` : "this order"}. The order stays as it is until you choose.`,
		`${orderName(number, vendor)}: ${listed(changedKinds(changes))} changed`
	);
}

/** Held when an email comes so long before or after the order that its number was likely used again. */
export function reusedNumber(
	order: OrderWithParts,
	reading: Reading,
	emailDay: string
): Doubt | null {
	const day = reading.orderDate ?? emailDay;
	if (!isFarApart(order.day, day)) return null;
	const number = cleanNumber(order.orderNumber ?? "");
	const full = (date: string) => shortDate(date, "0000-01-01");
	return review(
		`This email is from ${full(day)}, but ${number ? `order ${number}` : "the order it matches"} is from ${full(order.day!)}. If it is about a newer order, change the order number before you save.`,
		`${orderName(number, order.vendor.name)}: too long ago to be sure`
	);
}

/** Why an admin should look before these readings are used, or null when they can be applied. */
export async function findDoubt(
	db: DbInstance,
	readings: Reading[],
	emailDay: string
): Promise<Doubt | null> {
	const earlier: Reading[] = [];
	for (const reading of readings) {
		if (reading.type === "none") continue;
		const unclear = readingDoubt(reading);
		if (unclear) return unclear;

		const order = await findOrder(db, reading, emailDay);
		if (
			!order &&
			!hasNumber(reading.orderNumber) &&
			(await ordersWithPo(db, reading, emailDay)).length > 1
		) {
			return review(
				`Several orders have purchase order ${reading.poNumber}. Enter the order number this email is for.`,
				"More than one matching order"
			);
		}
		const reused = order && reusedNumber(order, reading, emailDay);
		if (reused) return reused;
		if (!order && needsOrder(reading)) return NO_ORDER;
		const badItems = itemDoubt(reading);
		if (badItems) return badItems;

		const key = orderKey(reading.vendor, reading.orderNumber);
		const twins = earlier.filter(
			(r) => key && r.type === "order" && orderKey(r.vendor, r.orderNumber) === key
		);
		for (const known of [...(order ? [order] : []), ...twins]) {
			const doubt = disagreement(known, reading, order?.vendor.name ?? reading.vendor.trim());
			if (doubt) return doubt;
		}
		earlier.push(reading);
	}
	return null;
}
