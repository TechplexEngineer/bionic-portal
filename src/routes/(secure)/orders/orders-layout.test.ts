// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, tick } from "svelte";
import Layout from "./+layout.svelte";

const mocks = vi.hoisted(() => ({
	page: { url: new URL("http://localhost/orders") },
	invalidateAll: vi.fn(),
	submit: null as null | ((input: { cancel: () => void }) => unknown)
}));
vi.mock("$app/state", () => ({ page: mocks.page }));
vi.mock("$app/navigation", () => ({ invalidateAll: mocks.invalidateAll }));
vi.mock("$app/forms", () => ({
	enhance: (_: HTMLElement, submit: typeof mocks.submit) => {
		mocks.submit = submit;
		return {};
	}
}));
beforeEach(() => mocks.invalidateAll.mockReset());
afterEach(cleanup);

const show = (path: string, over: object = {}) => {
	mocks.page.url = new URL(`http://localhost${path}`);
	const data = {
		isAdmin: true,
		toReview: 3,
		checkedText: "Gmail checked 12 min ago",
		name: "Jordan Lee",
		...over
	};
	const children = createRawSnippet(() => ({ render: () => "<p>page</p>" }));
	render(Layout, { data, children } as never);
};
type Finish = (input: { result: object }) => Promise<void>;
const button = () => screen.getByRole("button", { name: "Check now" });

describe("orders header", () => {
	it("marks the current tab and what waits for an admin", () => {
		show("/orders/emails/e1");
		expect(screen.getByRole("link", { name: "Emails 3 to review" })).toHaveAttribute(
			"aria-current",
			"page"
		);
		expect(screen.getByRole("link", { name: "Orders" })).not.toHaveAttribute("aria-current");
		expect(button().closest("form")).toHaveAttribute("action", "/orders?/check");
	});

	it("hides admin parts from others, and Gmail from the other pages", () => {
		show("/orders", { isAdmin: false });
		expect(screen.queryByRole("button")).toBeNull();
		expect(screen.getByRole("link", { name: "Emails" })).toBeInTheDocument();
		expect(screen.getByText("Gmail checked 12 min ago")).toBeInTheDocument();
		cleanup();
		show("/orders/requests");
		expect(screen.getByText("Jordan Lee")).toBeInTheDocument();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("shows Check now working, ignores a second press, then shows the message", async () => {
		show("/orders/emails");
		const cancel = vi.fn();
		const finish = mocks.submit!({ cancel }) as Finish;
		await tick();
		expect(screen.getByText("Checking Gmail…")).toBeInTheDocument();
		expect(button()).toHaveAttribute("aria-disabled", "true");
		mocks.submit!({ cancel });
		expect(cancel).toHaveBeenCalledOnce();

		await finish({ result: { type: "failure", data: { message: "Connect Gmail again." } } });
		await tick();
		expect(screen.getByRole("status")).toHaveTextContent("Connect Gmail again.");
		expect(mocks.invalidateAll).toHaveBeenCalledOnce();
		expect(button()).toHaveAttribute("aria-disabled", "false");
	});

	it("says so when the check breaks", async () => {
		show("/orders");
		const finish = mocks.submit!({ cancel: vi.fn() }) as Finish;
		await finish({ result: { type: "error", error: {} } });
		await tick();
		expect(screen.getByRole("status")).toHaveTextContent("Couldn’t check Gmail. Try again.");
	});
});
