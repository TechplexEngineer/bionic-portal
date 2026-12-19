// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$app/forms", () => ({ enhance: () => ({}) }));
afterEach(cleanup);

const vendors = [
	{ id: "a", name: "AndyMark", from: "andymark.com", text: "", by: "", waiting: 2 },
	{
		id: "w",
		name: "West Coast",
		from: "wcp.com",
		text: "Part starts WCP-.",
		by: "Alex Chen, Nov 2",
		waiting: 0
	}
];
const show = (isAdmin: boolean, currentId = "w") =>
	render(Page, { data: { isAdmin, currentId, vendors }, form: null } as never);

describe("vendors page", () => {
	it("shows non-admins a read-only view with the note", () => {
		show(false);
		expect(screen.getByText("Part starts WCP-.")).toBeInTheDocument();
		expect(
			screen.getByText(/Last changed by Alex Chen, Nov 2\. Only admins can change instructions\./)
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
		expect(screen.queryByLabelText("Instructions for reading these emails")).toBeNull();
	});

	it("shows admins the form, the waiting badge and states", () => {
		show(true, "a");
		expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Try on past emails" })).toBeEnabled();
		expect(screen.getByText("2 to review")).toBeInTheDocument();
		expect(screen.getByText("Has instructions")).toBeInTheDocument();
		expect(screen.getByText("No instructions")).toBeInTheDocument();
	});
});
