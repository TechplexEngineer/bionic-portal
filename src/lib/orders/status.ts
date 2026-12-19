import { daysBetween, localDate, shortDate, weekdayDate } from "./format";
import type { OrderStatus, ShownStatus } from "./types";

export const STATUS_BADGES: Record<ShownStatus, string> = {
	Placed: "text-bg-warning",
	Shipped: "text-bg-info",
	Delivered: "text-bg-primary",
	Unknown: "text-bg-secondary"
};

const PLACED_QUIET_DAYS = 14;
const SHIPPED_QUIET_DAYS = 45;
const NO_UPDATE_DAYS = 60;

type OrderLike = {
	status: OrderStatus;
	orderDate: string | null;
	parcels: { carrierUpdatedAt: Date | null }[];
	updatedAt: Date;
};

/** Stored status, except an order that has gone quiet is shown as Unknown. `today` is YYYY-MM-DD. */
export const shownStatus = (order: OrderLike, today: string): ShownStatus => {
	if (order.status === "Delivered") return "Delivered";
	if (order.status === "Placed") {
		const date = order.orderDate ?? localDate(order.updatedAt);
		return order.parcels.length === 0 && daysBetween(date, today) > PLACED_QUIET_DAYS
			? "Unknown"
			: "Placed";
	}
	const stamps = order.parcels.flatMap((p) =>
		p.carrierUpdatedAt ? [p.carrierUpdatedAt.getTime()] : []
	);
	const last = stamps.length ? new Date(Math.max(...stamps)) : order.updatedAt;
	return daysBetween(localDate(last), today) > SHIPPED_QUIET_DAYS ? "Unknown" : "Shipped";
};

export const orderGroup = (
	shown: ShownStatus,
	orderDate: string | null,
	today: string
): "Not here yet" | "Delivered" | "No delivery update" => {
	if (shown === "Delivered") return "Delivered";
	if (shown === "Unknown" && orderDate && daysBetween(orderDate, today) > NO_UPDATE_DAYS) {
		return "No delivery update";
	}
	return "Not here yet";
};

export const parcelNote = (
	parcel: { status: string; estDelivery: string | null; deliveredOn: string | null },
	today: string
): string => {
	switch (parcel.status) {
		case "delivered":
			return parcel.deliveredOn ? `Delivered ${shortDate(parcel.deliveredOn, today)}` : "Delivered";
		case "out_for_delivery":
			return "Out for delivery";
		case "in_transit":
			return parcel.estDelivery
				? `In transit, due ${weekdayDate(parcel.estDelivery, today)}`
				: "In transit";
		case "pre_transit":
			return "Label created";
		case "available_for_pickup":
			return "Ready for pickup";
		case "return_to_sender":
			return "Being returned to the sender";
		case "failure":
		case "error":
		case "cancelled":
			return "Delivery problem, check with the carrier";
		default:
			return "Waiting for the carrier";
	}
};

/** The line under an order that its parcels cannot explain; empty when the parcels speak for it. */
export const orderNote = (
	order: { arrivedBy: string | null; parcels: unknown[] },
	shown: ShownStatus,
	_today: string
): string => {
	if (shown === "Delivered") return order.arrivedBy ? `Arrived, marked by ${order.arrivedBy}` : "";
	if (shown === "Unknown") {
		return order.parcels.length ? "No delivery update found" : "No shipping email found";
	}
	return order.parcels.length ? "" : "No tracking number yet";
};
