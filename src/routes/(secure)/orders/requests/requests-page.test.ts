// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_PARTS } from "$lib/orders/fixture";
import type { OrderedView, RequestView } from "$lib/server/orders/requests";
import Page from "./+page.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({}) }));
afterEach(cleanup);

const waiting: RequestView = {
	id: "q1",
	item: "Blue threadlocker",
	qty: 1,
	vendor: "",
	part: "",
	url: "",
	notes: "",
	by: "Sam Rivera",
	day: "2026-12-18",
	canEdit: true,
	href: null,
	got: 0,
	needs: "Needs vendor",
	maybe: null
};
const ordered: OrderedView = {
	id: "q2",
	item: "Locknuts",
	qty: 2,
	by: "Alex Chen",
	day: "2026-12-16",
	status: "Placed",
	where: "McMaster-Carr, order S-1017",
	note: "Ordered Dec 17",
	seen: "o1:locknut"
};
const show = (over: object = {}, form: object | null = null) =>
	render(Page, {
		data: {
			isAdmin: true,
			today: "2026-12-18",
			edit: null,
			parts: FIXTURE_PARTS,
			waiting: [waiting],
			ordered: [ordered],
			...over
		},
		form
	} as never);

describe("requests page", () => {
	it("lists waiting and ordered requests, with Undo only for admins", () => {
		show();
		expect(screen.getByRole("heading", { name: "Waiting to be ordered" })).toBeInTheDocument();
		expect(screen.getByText("Blue threadlocker")).toBeInTheDocument();
		const row = screen.getByText("Locknuts").closest("article")!;
		expect(within(row).getByText("Placed")).toHaveClass("badge", "text-bg-warning");
		expect(
			within(row).getByRole("button", { name: "Move Locknuts back to waiting" })
		).toBeVisible();
		cleanup();
		show({ isAdmin: false });
		expect(screen.queryByRole("button", { name: /back to waiting/ })).toBeNull();
	});

	it("says so when nothing waits, and hides Ordered when there is none", () => {
		show({ waiting: [], ordered: [] });
		expect(screen.getByText("Nothing is waiting to be ordered.")).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Ordered" })).toBeNull();
	});

	it("shows a removed request with an Undo that restores it", () => {
		show({ waiting: [] }, { removed: { id: "q1", item: "Blue threadlocker" } });
		expect(screen.getByRole("status")).toHaveTextContent("Removed “Blue threadlocker”.");
		const undo = screen.getByRole("button", { name: "Put back Blue threadlocker" });
		expect(undo.closest("form")).toHaveAttribute("action", "?/restore");
		expect(screen.queryByText("Nothing is waiting to be ordered.")).toBeNull();
	});

	it("shows a refusal on the request it belongs to and the notice for an added one", () => {
		show({}, { requestId: "q1", message: "This request changed or is gone. Reload to see it." });
		expect(screen.getByRole("alert")).toHaveTextContent("changed or is gone");
		cleanup();
		show({}, { notice: "Added “gears”." });
		expect(screen.getByText("Added “gears”.")).toHaveClass("alert-success");
	});

	it("opens the edit panel named in the address", () => {
		show({ edit: "q1" });
		expect(screen.getByLabelText("Item")).toHaveValue("Blue threadlocker");
	});
});
