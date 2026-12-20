import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_PARTS, FIXTURE_TODAY } from "$lib/orders/fixture";
import RequestForm from "./RequestForm.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({}) }));

afterEach(cleanup);

const show = (over: object = {}) =>
	render(RequestForm, { parts: FIXTURE_PARTS, today: FIXTURE_TODAY, ...over });
const type = (label: string | RegExp, value: string) =>
	fireEvent.input(screen.getByLabelText(label), { target: { value } });

describe("RequestForm", () => {
	it("posts to the add action and asks for nothing but the wording and a quantity", () => {
		show();
		expect(screen.getByRole("button", { name: "Add request" }).closest("form")).toHaveAttribute(
			"action",
			"?/add"
		);
		expect(screen.getByLabelText("Quantity")).toHaveValue(1);
		expect(screen.getByText(/paste a link/)).toBeInTheDocument();
		expect(screen.queryByText("Ordered before")).toBeNull();
		expect(screen.getByRole("button", { name: "Add request" })).toBeDisabled();
	});

	it("suggests past purchases while typing, and a pick fills the vendor and part", async () => {
		const { container } = show();
		await type("What do you need?", "20dp geer");
		expect(screen.getByText("Ordered before")).toBeInTheDocument();
		const picks = screen.getAllByRole("button", { pressed: false });
		expect(picks.length).toBeGreaterThan(0);
		expect(screen.getByLabelText("Buy from (optional)")).toHaveValue("West Coast Products");
		expect(screen.getByText(/Suggested from the closest match, last ordered/)).toBeInTheDocument();

		await fireEvent.click(picks[0]);
		expect(screen.getByLabelText("What do you need?")).toHaveValue(
			picks[0].querySelector(".fw-semibold")!.textContent
		);
		expect(screen.getByText(/Suggested from your pick/)).toBeInTheDocument();
		expect(screen.getByLabelText("Buy from (optional)")).toHaveValue("West Coast Products");
		expect(container.querySelector('input[name="part"]')).toHaveValue("WCP-S020");
	});

	it("drops the part number when the vendor is changed away from the picked part", async () => {
		const { container } = show();
		await type("What do you need?", "20dp geer");
		await fireEvent.click(screen.getAllByRole("button", { pressed: false })[0]);
		await type("Buy from (optional)", "Amazon");
		expect(container.querySelector('input[name="part"]')).toHaveValue("");
		expect(screen.queryByText(/Suggested from/)).toBeNull();
	});

	it("shows the vendor and no suggestions for a link, and asks for the part of a WCP link", async () => {
		show();
		await type("What do you need?", "https://www.amazon.com/dp/wire");
		expect(screen.queryByLabelText("Buy from (optional)")).toBeNull();
		expect(screen.getByText("Amazon")).toBeInTheDocument();
		expect(screen.queryByLabelText("Part number")).toBeNull();

		await type("What do you need?", "https://wcproducts.com/products/spur-gears");
		expect(screen.getByText("West Coast Products")).toBeInTheDocument();
		expect(screen.getByLabelText("Part number")).toHaveAttribute("name", "part");
		expect(screen.getByText(/like WCP-S020\./)).toBeInTheDocument();
		expect(screen.queryByText("Ordered before")).toBeNull();
	});

	it("flags a quantity that is not a whole number from 1", async () => {
		show();
		await type("What do you need?", "gears");
		await type("Quantity", "0");
		expect(screen.getByText("Enter 1 or more.")).toBeInTheDocument();
		expect(screen.getByLabelText("Quantity")).toHaveClass("is-invalid");
		await type("Quantity", "3");
		expect(screen.queryByText("Enter 1 or more.")).toBeNull();
	});

	it("keeps what was typed when the server refused it, and shows the notice until typing", async () => {
		show({
			values: { item: "washers", qty: "0", vendor: "McMaster-Carr", part: "" },
			errors: { qty: "Enter 1 or more." }
		});
		expect(screen.getByLabelText("What do you need?")).toHaveValue("washers");
		expect(screen.getByLabelText("Quantity")).toHaveValue(0);
		expect(screen.getByLabelText("Buy from (optional)")).toHaveValue("McMaster-Carr");
		expect(screen.getByText("Enter 1 or more.")).toBeInTheDocument();
		cleanup();

		const { rerender } = show({ notice: "Added “gears”.", noticeId: "a" });
		expect(screen.getByRole("status")).toHaveTextContent("Added “gears”.");
		await type("What do you need?", "x");
		expect(screen.queryByRole("status")).toBeNull();
		// The same item again is a new request, so the notice comes back.
		await rerender({
			parts: FIXTURE_PARTS,
			today: FIXTURE_TODAY,
			notice: "Added “gears”.",
			noticeId: "b"
		});
		expect(screen.getByRole("status")).toHaveTextContent("Added “gears”.");
	});
});
