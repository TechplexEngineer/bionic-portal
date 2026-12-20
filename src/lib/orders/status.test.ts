import { describe, expect, it } from "vitest";
import { STATUS_BADGES, orderGroup, orderNote, parcelNote, shownStatus } from "./status";

const TODAY = "2026-12-18";
const d = (iso: string) => new Date(iso + "T15:00:00Z");
const order = (o: Partial<Parameters<typeof shownStatus>[0]>) => ({
	status: "Placed" as const,
	orderDate: "2026-12-17",
	parcels: [],
	updatedAt: d("2026-12-17"),
	...o
});

describe("shownStatus", () => {
	it("keeps Placed up to 14 days and shows Unknown after", () => {
		expect(shownStatus(order({ orderDate: "2026-12-04" }), TODAY)).toBe("Placed");
		expect(shownStatus(order({ orderDate: "2026-12-03" }), TODAY)).toBe("Unknown");
	});
	it("shows a Placed order with no parcel for 15 days as Unknown", () => {
		expect(shownStatus(order({ orderDate: "2026-12-03" }), TODAY)).toBe("Unknown");
	});
	it("keeps Placed when a parcel exists", () => {
		const parcels = [{ carrierUpdatedAt: null }];
		expect(shownStatus(order({ orderDate: "2026-10-01", parcels }), TODAY)).toBe("Placed");
	});
	it("shows Shipped until 45 quiet days", () => {
		const shipped = (iso: string) =>
			order({
				status: "Shipped",
				parcels: [{ carrierUpdatedAt: d(iso) }, { carrierUpdatedAt: null }]
			});
		expect(shownStatus(shipped("2026-11-03"), TODAY)).toBe("Shipped");
		expect(shownStatus(shipped("2026-11-02"), TODAY)).toBe("Unknown");
	});
	it("uses the newest parcel update", () => {
		const o = order({
			status: "Shipped",
			parcels: [{ carrierUpdatedAt: d("2026-09-01") }, { carrierUpdatedAt: d("2026-12-10") }]
		});
		expect(shownStatus(o, TODAY)).toBe("Shipped");
	});
	it("falls back to updatedAt for Shipped with no parcel updates", () => {
		expect(shownStatus(order({ status: "Shipped", updatedAt: d("2026-12-01") }), TODAY)).toBe(
			"Shipped"
		);
		expect(shownStatus(order({ status: "Shipped", updatedAt: d("2026-09-01") }), TODAY)).toBe(
			"Unknown"
		);
	});
	it("never changes Delivered", () => {
		expect(shownStatus(order({ status: "Delivered", orderDate: "2025-01-01" }), TODAY)).toBe(
			"Delivered"
		);
	});
});

describe("orderGroup", () => {
	it("groups orders", () => {
		expect(orderGroup("Delivered", "2020-01-01", TODAY)).toBe("Delivered");
		expect(orderGroup("Placed", "2026-12-17", TODAY)).toBe("Not here yet");
		expect(orderGroup("Shipped", "2025-01-01", TODAY)).toBe("Not here yet");
		expect(orderGroup("Unknown", "2026-10-19", TODAY)).toBe("Not here yet");
		expect(orderGroup("Unknown", "2026-10-18", TODAY)).toBe("No delivery update");
		expect(orderGroup("Unknown", null, TODAY)).toBe("Not here yet");
	});
});

describe("notes", () => {
	const p = (status: string, extra = {}) => ({
		status,
		estDelivery: null,
		deliveredOn: null,
		...extra
	});
	it("describes parcels", () => {
		expect(parcelNote(p("in_transit", { estDelivery: "2026-12-21" }), TODAY)).toBe(
			"In transit, due Mon, Dec 21"
		);
		expect(parcelNote(p("in_transit"), TODAY)).toBe("In transit");
		expect(parcelNote(p("out_for_delivery"), TODAY)).toBe("Out for delivery");
		expect(parcelNote(p("delivered", { deliveredOn: "2026-11-20" }), TODAY)).toBe(
			"Delivered Nov 20"
		);
		expect(parcelNote(p("pre_transit"), TODAY)).toBe("Label created");
		expect(parcelNote(p("available_for_pickup"), TODAY)).toBe("Ready for pickup");
		expect(parcelNote(p("return_to_sender"), TODAY)).toBe("Being returned to the sender");
		expect(parcelNote(p("failure"), TODAY)).toBe("Delivery problem, check with the carrier");
		expect(parcelNote(p("unknown"), TODAY)).toBe("Waiting for the carrier");
	});
	it("describes orders", () => {
		expect(orderNote({ arrivedBy: null, parcels: [] }, "Placed", TODAY)).toBe(
			"No tracking number yet"
		);
		expect(orderNote({ arrivedBy: null, parcels: [] }, "Unknown", TODAY)).toBe(
			"No shipping email found"
		);
		expect(orderNote({ arrivedBy: null, parcels: [{}] }, "Unknown", TODAY)).toBe(
			"No delivery update found"
		);
		expect(orderNote({ arrivedBy: "Jordan Lee", parcels: [] }, "Delivered", TODAY)).toBe(
			"Arrived, marked by Jordan Lee"
		);
		expect(orderNote({ arrivedBy: null, parcels: [{}] }, "Shipped", TODAY)).toBe("");
	});
	it("has a badge for every shown status", () => {
		expect(STATUS_BADGES).toEqual({
			Placed: "text-bg-warning",
			Shipped: "text-bg-info",
			Delivered: "text-bg-primary",
			Unknown: "text-bg-secondary"
		});
	});
});
