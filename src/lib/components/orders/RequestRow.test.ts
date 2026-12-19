import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestView } from "$lib/server/orders/requests";
import RequestRow from "./RequestRow.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({}) }));

afterEach(cleanup);

const request: RequestView = {
	id: "q1",
	item: "spur gears",
	qty: 3,
	vendor: "West Coast Products",
	part: "",
	url: "https://wcproducts.com/products/spur-gears",
	notes: "The 20 tooth ones",
	by: "Sam Rivera",
	day: "2026-12-15",
	canEdit: true,
	href: "https://wcproducts.com/products/spur-gears",
	got: 0,
	needs: "Needs part number",
	maybe: null
};
const show = (over: object = {}, requestOver: Partial<RequestView> = {}) => {
	const ontoggle = vi.fn();
	render(RequestRow, {
		isAdmin: true,
		today: "2026-12-18",
		open: false,
		ontoggle,
		onclose: vi.fn(),
		...over,
		request: { ...request, ...requestOver }
	});
	return ontoggle;
};

describe("RequestRow", () => {
	it("shows the request, who asked and when, and what it still needs", () => {
		show();
		const link = screen.getByRole("link", { name: "spur gears" });
		expect(link).toHaveAttribute("href", request.href);
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
		expect(screen.getByText("Sam Rivera, Dec 15")).toBeInTheDocument();
		expect(screen.getByText("The 20 tooth ones")).toBeInTheDocument();
		expect(screen.getByText("Qty 3")).toBeInTheDocument();
		expect(screen.getByText("Needs part number")).toHaveClass("badge", "text-bg-warning");
	});

	it("does not link a request without a safe address, and copes with no requester", () => {
		show({}, { href: null, by: "", needs: "", vendor: "", day: "2026-12-18" });
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.getByText("spur gears")).toBeInTheDocument();
		expect(screen.getByText("today")).toBeInTheDocument();
		expect(screen.getByText("No vendor yet")).toBeInTheDocument();
	});

	it("offers admin buttons by role and edit and remove by ownership", () => {
		show({ isAdmin: false }, { canEdit: false });
		for (const name of [/Mark spur gears/, /Edit spur gears/, /Remove spur gears/]) {
			expect(screen.queryByRole("button", { name })).toBeNull();
		}
		cleanup();
		show({ isAdmin: false });
		expect(screen.getByRole("button", { name: "Edit spur gears" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove spur gears" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Mark/ })).toBeNull();
		cleanup();
		show();
		expect(screen.getByRole("button", { name: "Mark spur gears as ordered" })).toBeInTheDocument();
	});

	it("opens the edit panel with the saved values, or with what was typed after a refusal", async () => {
		const ontoggle = show();
		await fireEvent.click(screen.getByRole("button", { name: "Edit spur gears" }));
		expect(ontoggle).toHaveBeenCalledOnce();
		cleanup();

		show({ open: true });
		expect(screen.getByLabelText("Item")).toHaveValue("spur gears");
		expect(screen.getByLabelText("Quantity")).toHaveValue(3);
		expect(screen.getByLabelText("Notes")).toHaveValue("The 20 tooth ones");
		cleanup();

		show({
			open: true,
			typed: { item: "gears?", qty: "x", vendor: "", part: "", url: "ftp://x", notes: "" },
			problem: "Enter a web address that starts with http:// or https://."
		});
		expect(screen.getByLabelText("Item")).toHaveValue("gears?");
		expect(screen.getByLabelText("Link")).toHaveValue("ftp://x");
		expect(screen.getByRole("alert")).toHaveTextContent("http://");
	});

	it("words a suggestion for an admin and for everyone else", () => {
		const maybe = {
			lineKey: "o1:neo",
			name: "NEO Vortex motor",
			sku: "REV-1",
			qty: 2,
			orderId: "o1",
			orderNumber: "S-1015",
			date: "2026-12-11"
		};
		show({}, { maybe });
		expect(
			screen.getByText("Is this the NEO Vortex motor ordered Dec 11 (quantity 2, order S-1015)?")
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Yes, ordered" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "No" })).toBeInTheDocument();
		cleanup();
		show({ isAdmin: false }, { maybe });
		expect(
			screen.getByText(
				"This may be the NEO Vortex motor ordered Dec 11 (quantity 2, order S-1015). An admin needs to confirm it."
			)
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Yes, ordered" })).toBeNull();
	});
});
