import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import type { OrderView } from "$lib/server/orders/queries";
import OrderRow from "./OrderRow.svelte";

type Finish = (input: { result: object; update: () => Promise<void> }) => Promise<void>;
const sent = vi.hoisted(() => ({ submit: null as null | (() => unknown) }));
vi.mock("$app/forms", () => ({
	enhance: (_: HTMLElement, submit: typeof sent.submit) => {
		sent.submit = submit;
		return {};
	}
}));

const order: OrderView = {
	id: "o2",
	vendor: "West Coast Products",
	date: "2026-12-14",
	shown: "Shipped",
	group: "Not here yet",
	summary: "20T gear + 1 more",
	orderNumber: "S-1016",
	poNumber: null,
	totalCents: 18984,
	parcels: [
		{ label: "UPS …456784", url: "https://www.ups.com/track?tracknum=1Z", note: "In transit" },
		{ label: "Parcel …1", url: null, note: "Waiting for the carrier" }
	],
	note: "",
	items: [
		{ name: "20T gear", sku: "WCP-S020", qty: 4, unitCents: 1399, totalCents: 5596 },
		{ name: "Wire", sku: "", qty: 100, unitCents: null, totalCents: null }
	],
	emails: [
		{ id: "e7", day: "2026-12-14", subject: "Order confirmation", did: "Created the order" }
	],
	receipt: { emailId: "e7", attachmentId: "a1" },
	correctEmailId: "e7",
	canMarkArrived: false,
	canUndoArrived: false
};
const show = (over: object = {}, orderOver: Partial<OrderView> = {}) => {
	const ontoggle = vi.fn();
	const props = {
		today: "2026-12-18",
		isAdmin: true,
		open: true,
		problem: "",
		ontoggle,
		onarrived: () => {}
	};
	render(OrderRow, { ...props, ...over, order: { ...order, ...orderOver } });
	return ontoggle;
};
const toggle = () => screen.getByRole("button", { name: /West Coast Products/ });

describe("OrderRow", () => {
	it("is a button that opens the order", async () => {
		const ontoggle = show({ open: false });
		expect(toggle()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("table")).toBeNull();
		expect(screen.getByText("Shipped")).toHaveClass("badge", "text-bg-info");
		expect(screen.getByText("$189.84")).toBeInTheDocument();
		await fireEvent.click(toggle());
		expect(ontoggle).toHaveBeenCalledOnce();
	});

	it("shows the order number below the vendor while closed", () => {
		show({ open: false });
		expect(screen.getByText("West Coast Products").nextElementSibling).toHaveTextContent(
			/^Order S-1016$/
		);
	});

	it("leaves the order number out when there is none", () => {
		show({ open: false }, { orderNumber: null });
		expect(screen.getByText("West Coast Products").nextElementSibling).toHaveTextContent(
			/^20T gear \+ 1 more$/
		);
	});

	it("shows the items, every parcel and the emails when open", () => {
		show();
		expect(toggle()).toHaveAttribute("aria-expanded", "true");
		const rows = within(screen.getByRole("table")).getAllByRole("row");
		expect(rows[1]).toHaveTextContent(/20T gear\s*WCP-S020\s*4\s*\$13.99\s*\$55.96/);
		expect(rows[2]).toHaveTextContent(/^Wire\s*100$/);
		expect(screen.getByRole("link", { name: "UPS …456784" })).toHaveAttribute(
			"href",
			"https://www.ups.com/track?tracknum=1Z"
		);
		expect(screen.getByText("Parcel …1").closest("a")).toBeNull();
		expect(screen.getByRole("link", { name: "Order confirmation" })).toHaveAttribute(
			"href",
			"/orders/emails/e7"
		);
		expect(screen.getByRole("link", { name: "Receipt (PDF)" })).toHaveAttribute(
			"href",
			"/orders/emails/e7/attachments/a1"
		);
	});

	it("offers corrections and arrival to admins only", () => {
		show({}, { canMarkArrived: true });
		expect(screen.getByRole("link", { name: "Correct this order" })).toHaveAttribute(
			"href",
			"/orders/emails/e7"
		);
		expect(screen.getByRole("button", { name: "Mark as arrived" }).closest("form")).toHaveAttribute(
			"action",
			"/orders?/arrived"
		);
	});

	it("hides them from everyone else", () => {
		show({ isAdmin: false }, { canMarkArrived: true, canUndoArrived: true });
		expect(screen.queryByText("Correct this order")).toBeNull();
		expect(screen.queryByText("Mark as arrived")).toBeNull();
		expect(screen.queryByText("Undo arrival")).toBeNull();
	});

	it("tells the page once it is marked as arrived, after the list changed", async () => {
		const onarrived = vi.fn();
		show({ onarrived }, { canMarkArrived: true });
		const finish = sent.submit!() as Finish;
		const update = vi.fn(async () => expect(onarrived).not.toHaveBeenCalled());
		await finish({ result: { type: "failure" }, update });
		expect(onarrived).not.toHaveBeenCalled();
		await finish({ result: { type: "success" }, update });
		expect(onarrived).toHaveBeenCalledExactlyOnceWith(true);
	});

	it("lets an admin undo an arrival, and tells the page", async () => {
		const onarrived = vi.fn();
		show({ onarrived }, { shown: "Delivered", canUndoArrived: true });
		expect(screen.queryByRole("button", { name: "Mark as arrived" })).toBeNull();
		expect(screen.getByRole("button", { name: "Undo arrival" }).closest("form")).toHaveAttribute(
			"action",
			"/orders?/undoArrived"
		);
		await (sent.submit!() as Finish)({ result: { type: "success" }, update: async () => {} });
		expect(onarrived).toHaveBeenCalledExactlyOnceWith(false);
	});

	it("shows why marking it failed", () => {
		show({ problem: "Too late" });
		expect(screen.getByRole("alert")).toHaveTextContent("Too late");
	});
});
