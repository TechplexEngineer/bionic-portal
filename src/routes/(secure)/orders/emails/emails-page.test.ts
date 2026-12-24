// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";
import Page from "./+page.svelte";

afterEach(cleanup);

const row = (id: string, status: string) => ({
	id,
	day: "2026-12-18",
	from: "a@example.com",
	subject: `Mail ${id}`,
	status,
	result: ""
});
const show = (over: object = {}) =>
	render(Page, {
		data: {
			isAdmin: true,
			today: "2026-12-19",
			toReview: [row("1", "Needs review")],
			unread: [row("2", "New")],
			done: [row("3", "Read")],
			hasOlder: true,
			notice: null,
			vendor: null,
			status: null,
			gmail: { connection: null },
			...over
		}
	} as never);
const titles = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const connect = () => screen.queryByRole("link", { name: "Connect Gmail" });

describe("emails page", () => {
	it("groups the emails, with older ones a click away", () => {
		show();
		expect(titles()).toEqual(["Needs your review", "Waiting to be read", "Done"]);
		expect(screen.getByRole("link", { name: /Mail 1/ })).toHaveAttribute(
			"href",
			"/orders/emails/1"
		);
		expect(screen.getByRole("link", { name: "Show older emails" })).toBeInTheDocument();
	});

	it("says whose emails these are, and keeps to that vendor for older ones", () => {
		const vendor = { id: "a&b", name: "AndyMark" };
		const { unmount } = show({ vendor });
		expect(screen.getByRole("heading", { level: 1, name: "Emails with AndyMark" })).toBeVisible();
		const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
		expect(href("Back to AndyMark")).toBe("/orders/vendors?id=a%26b");
		expect(href("Show older emails")).toBe("/orders/emails?older=1&vendor=a%26b");
		unmount();
		show({ vendor, toReview: [], unread: [], done: [], hasOlder: false });
		expect(screen.getByText("No emails with AndyMark yet.")).toBeInTheDocument();
	});

	it("filters by status, and keeps to that status and vendor", () => {
		const vendor = { id: "am", name: "AndyMark" };
		const { unmount } = show({ vendor, status: "Not an order", toReview: [], unread: [] });
		const nav = within(screen.getByRole("navigation", { name: "Filter by status" }));
		expect(nav.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
			["All", "/orders/emails?vendor=am"],
			["Read", "/orders/emails?vendor=am&status=Read"],
			["Corrected", "/orders/emails?vendor=am&status=Corrected"],
			["Reviewed", "/orders/emails?vendor=am&status=Reviewed"],
			["Not an order", "/orders/emails?vendor=am&status=Not+an+order"]
		]);
		expect(nav.getByRole("link", { current: "page" })).toHaveTextContent("Not an order");
		expect(screen.getByRole("link", { name: "Show older emails" })).toHaveAttribute(
			"href",
			"/orders/emails?older=1&vendor=am&status=Not+an+order"
		);
		unmount();
		show({ status: "Corrected", toReview: [], unread: [], done: [], hasOlder: false });
		expect(screen.getByText("No emails with this status.")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "All" })).toHaveAttribute("href", "/orders/emails");
	});

	it("offers to connect Gmail only when that is needed, without client-side navigation", () => {
		const { unmount } = show();
		expect(connect()).toHaveAttribute("data-sveltekit-reload");
		unmount();
		const email = "orders@example.com";
		const again = show({ gmail: { connection: { email, needsReconnect: true } } });
		expect(screen.getByText("Gmail needs to be connected again.")).toBeInTheDocument();
		expect(connect()).toHaveAttribute("href", "/oauth/gmail");
		again.unmount();
		show({ gmail: { connection: { email, needsReconnect: false } } });
		expect(connect()).toBeNull();
		expect(screen.getByText(/orders@example.com/)).toBeInTheDocument();
	});

	it("shows others who the emails wait for, and nothing about Gmail", () => {
		show({ isAdmin: false, gmail: null });
		expect(titles()[0]).toBe("Waiting for an admin");
		expect(connect()).toBeNull();
	});
});
