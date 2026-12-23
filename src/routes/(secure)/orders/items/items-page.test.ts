// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemView } from "$lib/orders/inventory";
import ItemPage from "./[id]/+page.svelte";
import Page from "./+page.svelte";

vi.mock("$app/forms", () => ({ enhance: () => {} }));
vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$app/state", () => ({ page: { params: { id: "a" } } }));
afterEach(cleanup);

const item = (id: string, name: string, more: Partial<ItemView> = {}): ItemView => ({
	id,
	name,
	partNumber: "",
	location: "",
	notes: "",
	byHand: false,
	onHand: 5,
	coming: 0,
	unconfirmed: 0,
	countedDay: null,
	countedBy: null,
	lastOrdered: null,
	removed: false,
	toCount: false,
	parts: [],
	...more
});
const items = [
	item("a", "Gear 20T", { toCount: true }),
	item("b", "Chain"),
	item("c", "Old radio", { removed: true })
];
const list = (canManage: boolean, count: object | null = null) =>
	render(Page, { data: { items, count, canManage, today: "2026-12-23" }, form: null } as never);
const detail = (canManage: boolean) =>
	render(ItemPage, {
		data: {
			item: item("a", "Gear 20T", {
				parts: ["am", "rev"].map((v) => ({ vendorId: v, key: "k", vendor: v, name: "G", sku: "" }))
			}),
			others: canManage ? [item("b", "20T gear")] : [],
			purchases: [],
			log: [],
			canManage,
			canSeparate: canManage,
			today: "2026-12-23"
		}
	} as never);

describe("items list", () => {
	it("searches and leaves out removed items", async () => {
		list(false);
		expect(screen.getByRole("link", { name: "Chain" })).toBeInTheDocument();
		expect(screen.queryByText("Old radio")).toBeNull();
		await fireEvent.input(screen.getByLabelText("Do we have…"), { target: { value: "gear" } });
		expect(screen.queryByRole("link", { name: "Chain" })).toBeNull();
		expect(screen.getByRole("link", { name: "Gear 20T" })).toBeInTheDocument();
	});

	it("offers only mentors and admins the count controls and removed items", () => {
		list(false);
		expect(screen.queryByRole("button", { name: "Start the annual count" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Removed/ })).toBeNull();
		cleanup();
		list(true);
		expect(screen.getByRole("button", { name: "Start the annual count" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /^Removed/ })).toBeInTheDocument();
	});

	it("lets a student count what is left", async () => {
		list(false, { day: "2026-12-20", by: "Jo", done: 1, total: 2 });
		expect(screen.getByText("1 of 2 counted. Started Dec 20 by Jo.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Finish the count" })).toBeNull();
		await fireEvent.click(screen.getByRole("button", { name: /^To count/ }));
		expect(screen.getByLabelText("Number of Gear 20T counted")).toBeInTheDocument();
		expect(screen.queryByLabelText("Number of Chain counted")).toBeNull();
	});

	it("warns while adding something that is listed already", async () => {
		list(false);
		await fireEvent.click(screen.getByRole("button", { name: "Add inventory" }));
		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "chain" } });
		expect(screen.getByRole("link", { name: "Chain (5 on hand)" })).toBeInTheDocument();
	});
});

describe("item page", () => {
	it("offers a student no merge, separate or remove", () => {
		detail(false);
		expect(screen.getByRole("button", { name: "Use" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Merge|Separate|Remove/ })).toBeNull();
	});

	it("suggests similar items to a mentor", () => {
		detail(true);
		expect(screen.getByRole("button", { name: "Merge 20T gear into this item" })).toBeVisible();
		expect(screen.getAllByRole("button", { name: /^Separate/ })).toHaveLength(2);
	});

	it("cancels inside the enhance callback, never in onsubmit", () => {
		for (const file of ["+page.svelte", "[id]/+page.svelte"]) {
			const source = readFileSync(`src/routes/(secure)/orders/items/${file}`, "utf8");
			expect(source).toMatch(/confirm\(question\)\)+ \{\s*cancel\(\);\s*return;/);
			expect(source).not.toContain("onsubmit");
		}
	});
});
