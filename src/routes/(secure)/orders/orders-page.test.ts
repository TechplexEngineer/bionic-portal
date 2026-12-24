// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ORDERS, FIXTURE_PARTS, FIXTURE_TODAY } from "$lib/orders/fixture";
import type { OrderView } from "$lib/server/orders/queries";
import Page from "./+page.svelte";

const { goto } = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock("$app/navigation", () => ({ goto, afterNavigate: () => {} }));
type Finish = (input: { result: object; update: () => Promise<void> }) => Promise<void>;
const sent = vi.hoisted(() => ({ submit: null as null | (() => unknown) }));
vi.mock("$app/forms", () => ({
	enhance: (_: HTMLElement, submit: typeof sent.submit) => {
		sent.submit = submit;
		return {};
	}
}));

beforeEach(() => goto.mockClear());
afterEach(cleanup);

const orders = FIXTURE_ORDERS.map((o, n): OrderView => {
	const delivered = n >= 4;
	return {
		id: o.id,
		vendor: o.vendor,
		date: o.date,
		shown: delivered ? "Delivered" : n === 3 ? "Unknown" : n ? "Shipped" : "Placed",
		group: delivered ? "Delivered" : "Not here yet",
		summary: o.lines[0].name,
		orderNumber: o.orderNumber,
		poNumber: null,
		totalCents: 100,
		parcels: [],
		note: "",
		items: o.lines.map((l) => ({ ...l, unitCents: null, totalCents: null })),
		emails: [{ id: `e-${o.id}`, day: o.date!, subject: `Mail ${o.id}`, did: "Created the order" }],
		receipt: null,
		correctEmailId: null,
		canMarkArrived: false,
		canUndoArrived: false
	};
});
const show = (over: object = {}, form: object | null = null) =>
	render(Page, {
		data: {
			isAdmin: true,
			today: FIXTURE_TODAY,
			older: false,
			open: null,
			hasOlder: false,
			orders,
			parts: FIXTURE_PARTS,
			openDays: [],
			...over
		},
		form
	} as never);
const search = () => screen.getByLabelText("When did we last order…");
const type = (value: string) => fireEvent.input(search(), { target: { value } });
const row = (name: RegExp) => screen.getByRole("button", { name });

describe("orders page", () => {
	it("lists the groups with counts and filters by status", async () => {
		show();
		const titles = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
		expect(titles()).toEqual(["Not here yet", "Delivered"]);
		expect(screen.getAllByRole("article")).toHaveLength(10);
		const filters = within(screen.getByRole("group", { name: "Filter by status" }));
		expect(filters.getAllByRole("button").map((b) => b.textContent?.trim())).toEqual([
			"All 10",
			"Placed 1",
			"Shipped 2",
			"Delivered 6",
			"Unknown 1"
		]);
		await fireEvent.click(filters.getByRole("button", { name: "Shipped 2" }));
		expect(filters.getByRole("button", { name: "Shipped 2" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);
		expect(titles()).toEqual(["Not here yet"]);
		expect(screen.getAllByRole("article")).toHaveLength(2);
	});

	it("opens one order at a time, showing items and history", async () => {
		show();
		await fireEvent.click(row(/McMaster-Carr/));
		expect(screen.getByRole("table")).toHaveTextContent("MC-S1032");
		expect(screen.getByText("Emails about this order")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Mail o1" })).toBeInTheDocument();
		await fireEvent.click(row(/DigiKey/));
		expect(screen.getByRole("table")).toHaveTextContent("DK-S004");
		await fireEvent.click(row(/DigiKey/));
		expect(screen.queryByRole("table")).toBeNull();
	});

	it("finds a misspelled part with its last date, quantity and price, then clears", async () => {
		show();
		await type("20DP gaer");
		const results = within(screen.getByRole("list")).getAllByRole("listitem");
		expect(screen.getByText(/parts, closest match first/).closest("[aria-live=polite]")).not.toBe(
			null
		);
		expect(results[0]).toHaveTextContent("20T 20DP spur gear");
		expect(results[0]).toHaveTextContent("West Coast Products, WCP-S020");
		expect(results[0]).toHaveTextContent("4 days ago");
		expect(results[0]).toHaveTextContent("Dec 14, 4 at $13.99");
		expect(results[0]).toHaveTextContent("Ordered 2 times:");
		expect(results[0].querySelector(".mark")).toHaveTextContent("20DP");
		expect(screen.queryAllByRole("article")).toHaveLength(0);

		await fireEvent.click(screen.getByRole("button", { name: "Clear" }));
		expect(search()).toHaveValue("");
		expect(search()).toHaveFocus();
		expect(screen.getAllByRole("article")).toHaveLength(10);
		expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
	});

	it("says when nothing matches", async () => {
		show();
		await type(" zzzz ");
		expect(screen.getByText("Nothing like “zzzz” in the order history")).toBeInTheDocument();
		expect(screen.queryByRole("list")).toBeNull();
	});

	it("opens a listed order from its search result", async () => {
		show();
		await type("20DP gear");
		await fireEvent.click(
			screen.getByRole("button", { name: "Open the Oct 14 order, quantity 2" })
		);
		await vi.waitFor(() => expect(screen.getByRole("table")).toHaveTextContent("WCP-S060K"));
		expect(search()).toHaveValue("");
		expect(goto).not.toHaveBeenCalled();
		const opened = screen
			.getAllByRole("button")
			.find((b) => b.ariaExpanded === "true" || b.getAttribute("aria-expanded") === "true");
		expect(opened).toHaveFocus();
	});

	it("loads an older order from its search result", async () => {
		show({ orders: orders.slice(0, 2), hasOlder: true });
		await type("20DP gear");
		await fireEvent.click(
			screen.getByRole("button", { name: "Open the Oct 14 order, quantity 2" })
		);
		expect(goto).toHaveBeenCalledWith("/orders?open=o7", expect.anything());
	});

	it("starts with the linked order open", () => {
		show({ open: "o4" });
		expect(screen.getByRole("table")).toHaveTextContent("DK-S004");
	});

	it("links to older orders only when there are some", () => {
		show({ hasOlder: true });
		expect(screen.getByRole("link", { name: "Show older orders" })).toHaveAttribute(
			"href",
			"/orders?older=1"
		);
		cleanup();
		show();
		expect(screen.queryByText("Show older orders")).toBeNull();
	});

	it.each([
		["the order's button", "All", /DigiKey/],
		["the filter when the order left the list", "Unknown", /^Unknown/]
	])("after an arrival says so and moves the focus to %s", async (_, filter, focused) => {
		const before = orders.map((o) => (o.id === "o4" ? { ...o, canMarkArrived: true } : o));
		const { rerender } = show({ orders: before, open: "o4" });
		await fireEvent.click(row(new RegExp(`^${filter}`)));
		const finish = sent.submit!() as Finish;
		const after = orders.map((o) =>
			o.id === "o4" ? { ...o, shown: "Delivered", group: "Delivered" } : o
		);
		const update = () =>
			rerender({
				data: {
					isAdmin: true,
					today: FIXTURE_TODAY,
					open: null,
					orders: after,
					parts: [],
					openDays: []
				}
			} as never);
		await finish({ result: { type: "success" }, update });
		await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("BUTTON"));
		expect(document.activeElement).toHaveTextContent(focused);
		expect(screen.getByRole("status")).toHaveTextContent("DigiKey order marked as arrived.");
	});

	it("says so when an arrival was undone", async () => {
		const { container } = show({
			orders: orders.map((o) => (o.id === "o7" ? { ...o, canUndoArrived: true } : o)),
			open: "o7"
		});
		await (sent.submit!() as Finish)({ result: { type: "success" }, update: async () => {} });
		await vi.waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				/^.+ order is no longer marked as arrived\.$/
			)
		);
		expect(container.querySelector("#order-o7 button")).toHaveFocus();
	});

	it("shows a failed arrival on its order", () => {
		show({ open: "o4" }, { orderId: "o4", message: "Already marked" });
		expect(screen.getByRole("alert")).toHaveTextContent("Already marked");
	});

	it("counts the old orders it would mark as arrived, and asks before it does", async () => {
		show({ openDays: ["2024-03-01", "2024-04-01"] });
		const button = screen.getByRole("button", { name: "Mark as arrived" });
		expect(button).toBeDisabled();
		await fireEvent.input(screen.getByLabelText("Ordered before"), {
			target: { value: "2024-04-01" }
		});
		expect(button).toHaveTextContent("Mark 1 order as arrived");
		expect(button).toBeEnabled();

		const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
		const cancel = vi.fn();
		(sent.submit as unknown as (input: object) => unknown)({ cancel });
		expect(ask).toHaveBeenCalledWith(expect.stringContaining("Mark 1 order as arrived?"));
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("offers that only to admins with open orders", () => {
		for (const over of [{ isAdmin: false, openDays: ["2024-03-01"] }, { openDays: [] }]) {
			show(over);
			expect(screen.queryByLabelText("Ordered before")).toBeNull();
			cleanup();
		}
	});

	it("says when there are no orders", () => {
		show({ orders: [], parts: [] });
		expect(screen.getByText("No orders yet.")).toBeInTheDocument();
	});
});
