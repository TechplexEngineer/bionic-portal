import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toDraft } from "$lib/orders/review";
import type { Reading } from "$lib/orders/types";
import EmailReview from "./EmailReview.svelte";

type Submit = (input: { cancel: () => void }) => unknown;
type Finish = (input: { result: object; update: () => Promise<void> }) => Promise<void>;
const submits = vi.hoisted(() => [] as unknown[]);
vi.mock("$app/forms", () => ({
	enhance: (_: HTMLElement, submit: unknown) => {
		submits.push(submit);
		return {};
	}
}));
type Leaving = { cancel: () => void; type?: string };
const leaving = vi.hoisted(() => ({ ask: null as null | ((input: Leaving) => void) }));
vi.mock("$app/navigation", () => ({
	beforeNavigate: (ask: typeof leaving.ask) => void (leaving.ask = ask)
}));
beforeEach(() => void (submits.length = 0));
afterEach(cleanup);

const reading: Reading = {
	type: "order",
	vendor: "AndyMark",
	orderNumber: "S-1018",
	orderDate: "2026-12-18",
	items: [
		{ name: "Belt", sku: "am-1", qty: 4, unitCents: 1500, flag: "" },
		{ name: "Bearing", sku: "am-2", qty: 1, unitCents: 3200, flag: "The quantity wasn’t clear." }
	],
	shippingCents: 1450,
	taxCents: 0,
	discountCents: null,
	totalCents: 13850,
	parcels: [],
	delivered: false
};
const conflict = {
	orderId: "o1",
	orderNumber: "S-1018",
	version: 3,
	changes: [{ field: "Quantity of Belt", now: "2", next: "4" }]
};
const props = (email: object = {}, over: object = {}) =>
	({
		email: {
			id: "e1",
			from: "orders@example.com",
			subject: "Order confirmation",
			day: "2026-12-18",
			body: "Thanks!\n<script>alert(1)</script><b>bold</b>",
			status: "Needs review",
			reason: "The total is off.",
			version: 7,
			beingRead: false,
			drafts: [toDraft(reading)],
			conflicts: [],
			others: [],
			related: { title: "", emails: [] },
			files: [{ id: "f", filename: "receipt.pdf", isPdf: true, missing: false }],
			gmailUrl: "https://mail.google.com/mail/u/0/#all/g",
			...email
		},
		isAdmin: true,
		vendors: [{ id: "v1", name: "AndyMark" }],
		today: "2026-12-19",
		form: null,
		...over
	}) as never;
const button = (name: string) => screen.queryByRole("button", { name });
const posted = (name: string) =>
	JSON.parse(document.querySelector<HTMLInputElement>(`form input[name=${name}]`)!.value);

describe("EmailReview", () => {
	it("checks the total again while a flagged quantity is corrected", async () => {
		render(EmailReview, props());
		expect(screen.getByText(/That’s off by \$32.00/)).toBeInTheDocument();
		expect(button("Save anyway")).toBeInTheDocument();
		expect(screen.getByText("The quantity wasn’t clear.")).toBeInTheDocument();
		const qty = screen.getAllByLabelText("Qty")[1];
		expect(qty).toHaveClass("bg-warning-subtle");

		await fireEvent.input(qty, { target: { value: "2" } });
		expect(screen.getByText("Adds up to the receipt total, $138.50.")).toBeInTheDocument();
		expect(screen.queryByText("The quantity wasn’t clear.")).toBeNull();
		expect(qty).not.toHaveClass("bg-warning-subtle");
		expect(button("Save")).toBeInTheDocument();
		expect(posted("readings")[0].items[1].qty).toBe("2");
		expect(screen.getByRole("link", { name: "Instructions for AndyMark" })).toHaveAttribute(
			"href",
			"/orders/vendors?id=v1"
		);
	});

	it("shows the body as text", async () => {
		const { container } = render(EmailReview, props());
		expect(screen.getByTitle("receipt.pdf")).toHaveAttribute(
			"src",
			"/orders/emails/e1/attachments/f#navpanes=0&view=FitH"
		);
		await fireEvent.click(button("Email")!);
		expect(screen.getByText(/<script>alert\(1\)<\/script><b>bold<\/b>/)).toBeInTheDocument();
		expect(container.querySelector("script, b")).toBeNull();
	});

	it("says so when a file is missing", () => {
		const files = [{ id: "f", filename: "receipt.pdf", isPdf: true, missing: true }];
		render(EmailReview, props({ files }));
		expect(screen.getByText(/doesn’t have the file receipt.pdf/)).toBeInTheDocument();
		expect(document.querySelector("iframe")).toBeNull();
	});

	it("adds and removes orders, items and parcels", async () => {
		render(EmailReview, props());
		await fireEvent.click(button("Add item")!);
		await fireEvent.click(button("Remove Belt")!);
		expect(posted("readings")[0].items.map((i: { name: string }) => i.name)).toEqual([
			"Bearing",
			""
		]);
		await fireEvent.click(button("Add another order")!);
		const types = screen.getAllByLabelText("This email is");
		await fireEvent.change(types[1], { target: { value: "shipping" } });
		await fireEvent.click(button("Add parcel")!);
		expect(screen.getAllByLabelText("Tracking number")).toHaveLength(2);
		await fireEvent.click(button("Remove order 1")!);
		expect(posted("readings")).toMatchObject([{ type: "shipping", parcels: [{}, {}] }]);
		expect(button("Remove order 1")).toBeNull();
	});

	it("compares a disagreeing email with its order, with a way to edit by hand", async () => {
		render(EmailReview, props({ conflicts: [conflict] }));
		expect(within(screen.getByRole("table")).getByText("Quantity of Belt")).toBeInTheDocument();
		expect(button("Update order")).toBeInTheDocument();
		expect(button("Keep order as it is")).toHaveAttribute("formaction", "?/keep");
		expect(posted("confirmed")).toEqual([{ orderId: "o1", version: 3 }]);
		await fireEvent.click(button("Edit by hand")!);
		expect(screen.queryByRole("table")).toBeNull();
		expect(screen.getByLabelText("This email is")).toHaveFocus();
		expect(posted("confirmed")).toEqual([{ orderId: "o1", version: 3 }]);
	});

	it("shows what a save would change, keeps what was typed and asks again after an edit", async () => {
		const { rerender } = render(EmailReview, props());
		const number = screen.getByLabelText("Order number");
		await fireEvent.input(number, { target: { value: "S-9" } });
		(submits[1] as Submit)({ cancel: () => {} });
		await rerender(props({}, { form: { message: "x", conflicts: [conflict] } }));
		expect(within(screen.getByRole("table")).getByText("Quantity of Belt")).toBeInTheDocument();
		expect(number).toHaveValue("S-9");
		expect(button("Update order")).toBeInTheDocument();
		expect(posted("confirmed")).toEqual([{ orderId: "o1", version: 3 }]);

		await fireEvent.input(number, { target: { value: "S-8" } });
		expect(screen.queryByRole("table")).toBeNull();
		expect(posted("confirmed")).toEqual([]);
	});

	it("names the other orders of a disagreeing email", () => {
		render(EmailReview, props({ conflicts: [conflict], others: ["order S-2", "order S-3"] }));
		expect(screen.getByText(/This email also has order S-2 and order S-3\./)).toBeInTheDocument();
	});

	it("asks before leaving with unsaved changes, but not after a save", async () => {
		const sure = vi.fn(() => false);
		vi.stubGlobal("confirm", sure);
		const leave = (type = "link") => {
			const cancel = vi.fn();
			leaving.ask!({ cancel, type });
			return cancel.mock.calls.length > 0;
		};
		render(EmailReview, props());
		expect(leave()).toBe(false);
		await fireEvent.input(screen.getByLabelText("Order number"), { target: { value: "S-9" } });
		expect(leave()).toBe(true);
		expect(sure).toHaveBeenCalledOnce();
		// Closing the tab: the browser asks by itself.
		expect(leave("leave")).toBe(true);
		expect(sure).toHaveBeenCalledOnce();
		sure.mockReturnValue(true);
		expect(leave()).toBe(false);
		sure.mockReturnValue(false);

		const refused = (submits[1] as Submit)({ cancel: () => {} }) as Finish;
		await refused({ result: { type: "failure" }, update: async () => {} });
		expect(leave()).toBe(true);
		const saved = (submits[1] as Submit)({ cancel: () => {} }) as Finish;
		let asked = true;
		await saved({ result: { type: "redirect" }, update: async () => void (asked = leave()) });
		expect(asked).toBe(false);
		vi.unstubAllGlobals();
	});

	it("takes new data while nothing was typed, and keeps what was typed after that", async () => {
		const { rerender } = render(EmailReview, props());
		const number = () => screen.getByLabelText("Order number");
		const drafts = [toDraft({ ...reading, orderNumber: "S-2" })];
		await rerender(props({ drafts, version: 8, reason: "New reason." }));
		expect(number()).toHaveValue("S-2");
		expect(screen.getByText("New reason.")).toBeInTheDocument();
		expect(document.querySelector("input[name=version]")).toHaveValue("8");

		await fireEvent.input(number(), { target: { value: "S-3" } });
		await rerender(props({ version: 9 }));
		expect(number()).toHaveValue("S-3");
		expect(document.querySelector("input[name=version]")).toHaveValue("8");
	});

	describe("reading again as another type", () => {
		const press = (type = "shipping") => {
			const cancel = vi.fn();
			const formData = new FormData();
			formData.set("type", type);
			// Its form comes first on the page.
			const done = (submits[0] as (input: object) => unknown)({ cancel, formData });
			return { cancel, finish: done as (input: object) => Promise<void> };
		};
		const drafts = [toDraft({ ...reading, type: "shipping", orderNumber: "S-7" })];
		const success = { type: "success", data: { drafts, note: "Check the PDF." } };

		it("fills the form for the admin to check and save", async () => {
			render(EmailReview, props());
			const again = button("A shipping update")!;
			expect(again).toHaveAttribute("name", "type");
			expect(again).toHaveValue("shipping");
			const { finish } = press();
			await waitFor(() =>
				expect(button("Save anyway")!.closest("section")).toHaveProperty("inert", true)
			);
			await finish({ result: success });
			expect(screen.getByLabelText("Order number")).toHaveValue("S-7");
			expect(screen.getByLabelText("This email is")).toHaveValue("shipping");
			expect(screen.getByText(/Nothing is saved yet.*Check the PDF\./)).toBeInTheDocument();
			expect(button("Save")!.closest("section")).toHaveProperty("inert", false);
		});

		it("opens the form when the email was being compared", async () => {
			render(EmailReview, props({ conflicts: [conflict] }));
			await press().finish({ result: success });
			expect(button("Keep order as it is")).toBeNull();
			expect(screen.getByLabelText("Order number")).toHaveValue("S-7");
		});

		it("asks before replacing what was typed, but not what was read", async () => {
			const sure = vi.fn(() => false);
			vi.stubGlobal("confirm", sure);
			render(EmailReview, props());
			await press().finish({ result: success });
			expect(sure).not.toHaveBeenCalled();
			await press("order").finish({ result: success });
			expect(sure).not.toHaveBeenCalled();
			await fireEvent.input(screen.getByLabelText("Order number"), { target: { value: "S-9" } });
			expect(press().cancel).toHaveBeenCalledOnce();
			expect(screen.getByLabelText("Order number")).toHaveValue("S-9");
			vi.unstubAllGlobals();
		});

		it("keeps the form when it fails", async () => {
			render(EmailReview, props());
			const failure = { type: "failure", status: 503, data: { message: "Try again later." } };
			await press().finish({ result: failure });
			expect(screen.getByRole("alert")).toHaveTextContent("Try again later.");
			expect(screen.getByLabelText("Order number")).toHaveValue("S-1018");
		});
	});

	it("shows why a save was refused", () => {
		render(EmailReview, props({}, { form: { message: "Someone else just changed this email." } }));
		expect(screen.getByRole("alert")).toHaveTextContent("Someone else just changed");
	});

	it("gives others a view without any way to change it", () => {
		const others = { isAdmin: false, vendors: [] };
		const { unmount } = render(EmailReview, props({ gmailUrl: null }, others));
		expect(screen.getByText("Only admins can correct emails.")).toBeInTheDocument();
		expect(screen.getByRole("table")).toHaveTextContent("Belt");
		expect(document.querySelector("form, input, select")).toBeNull();
		expect(screen.queryByText("Open in Gmail")).toBeNull();
		unmount();

		render(EmailReview, props({ gmailUrl: null, conflicts: [conflict] }, others));
		expect(screen.getByText("Only admins can update the order.")).toBeInTheDocument();
		expect(document.querySelector("form")).toBeNull();
		expect(button("Update order")).toBeNull();
	});
});
