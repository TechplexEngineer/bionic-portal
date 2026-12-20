// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
const { outcome } = vi.hoisted(() => ({ outcome: { result: null as unknown } }));
vi.mock("$app/forms", () => ({
	enhance: (form: HTMLFormElement, submit: (i: unknown) => (o: unknown) => Promise<void>) => {
		form.addEventListener("submit", async (e) => {
			e.preventDefault();
			const s = e.submitter as HTMLButtonElement;
			const done = submit({
				action: new URL(s.getAttribute("formaction")!, "http://x/"),
				cancel() {}
			});
			await done({ result: outcome.result, update: async () => {} });
		});
	}
}));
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

	it("shows the save notice", async () => {
		outcome.result = {
			type: "success",
			data: {
				notice: "Saved for AndyMark. New emails will be read this way.",
				from: "andymark.com"
			}
		};
		show(true, "a");
		await fireEvent.input(screen.getByLabelText("Instructions for reading these emails"), {
			target: { value: "New" }
		});
		await fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText("Saved for AndyMark. New emails will be read this way.")
		).toBeInTheDocument();
	});

	it("shows trial results as a before and now table, and the empty case", async () => {
		outcome.result = {
			type: "success",
			data: {
				tried: {
					results: [
						{
							emailId: "1",
							subject: "Order S-1",
							day: "Dec 18",
							state: "changed",
							changes: [{ field: "Quantity of Bearing", before: "1", after: "2" }]
						},
						{ emailId: "2", subject: "Order S-2", day: "Dec 17", state: "same", changes: [] },
						{ emailId: "3", subject: "Order S-3", day: "Dec 16", state: "failed", changes: [] }
					]
				}
			}
		};
		show(true, "a");
		await fireEvent.click(screen.getByRole("button", { name: "Try on past emails" }));
		expect(await screen.findByText("Tried on 3 emails: 1 would change")).toBeInTheDocument();
		expect(screen.getByRole("columnheader", { name: "Read before" })).toBeInTheDocument();
		expect(screen.getByRole("cell", { name: "2" })).toHaveClass("fw-semibold");
		expect(screen.getByText("Would change")).toBeInTheDocument();
		expect(screen.getByText("No change")).toBeInTheDocument();
		expect(screen.getByText("Couldn’t be read this time")).toBeInTheDocument();

		outcome.result = { type: "success", data: { tried: { results: [] } } };
		await fireEvent.click(screen.getByRole("button", { name: "Try on past emails" }));
		await waitFor(() =>
			expect(screen.getByText("No past emails from this vendor to try yet.")).toBeInTheDocument()
		);
	});
});
