import { describe, expect, it } from "vitest";
import { FIXTURE_ORDERS } from "./fixture";
import { type OrderInput, type RequestInput, lineKey, matchRequests } from "./requests";

const req = (o: Partial<RequestInput> & { id: string }): RequestInput => ({
	item: "x",
	qty: 1,
	vendor: "",
	part: "",
	url: "",
	requestedOn: "2026-12-01",
	markedBy: null,
	confirmedLine: null,
	rejectedLines: [],
	...o
});
const wcp = { vendor: "West Coast Products" };
const line60 = lineKey("o2", { sku: "WCP-S060", name: "" });

const order = (id: string, date: string, qty: number): OrderInput => ({
	id,
	vendor: "West Coast Products",
	orderNumber: id,
	date,
	lines: [{ key: "wcps060", name: "60T gear", sku: "WCP-S060", qty }]
});

describe("lineKey", () => {
	it("uses the sku, or the name without one", () => {
		expect(lineKey("o2", { sku: "WCP-S060", name: "gear" })).toBe("o2:wcps060");
		expect(lineKey("o2", { sku: "", name: "Blue Gear!" })).toBe("o2:bluegear");
	});
});

describe("a part number that arrives later", () => {
	const line = (name: string, sku: string) => ({ key: "", name, sku, qty: 1 });
	const gears = (...lines: OrderInput["lines"]): OrderInput => ({
		...order("o1", "2026-12-10", 1),
		lines
	});
	const got = (q: Partial<RequestInput>, ...lines: OrderInput["lines"]) =>
		matchRequests([req({ id: "a", item: "blue gear", ...q })], [gears(...lines)]).get("a");

	it("keeps what a person decided about the line", () => {
		const now = line("Blue gear", "B-1");
		expect(got({ confirmedLine: "o1:bluegear" }, now)).toMatchObject({
			got: 1,
			orders: [{ lineKey: "o1:b1" }]
		});
		expect(got({ rejectedLines: ["o1:bluegear"] }, now)).toBeUndefined();
		expect(
			got({ rejectedLines: ["o1:bluegear"], part: "B-1", vendor: wcp.vendor }, now)
		).toBeUndefined();
		expect(got({}, now)?.maybe).toBeDefined();
	});
	it("counts an answer once when two lines could be the one that was meant", () => {
		const both = [line("Blue gear", "B-1"), line("Blue gear", "B-2")];
		expect(got({ qty: 2, confirmedLine: "o1:bluegear" }, ...both)).toMatchObject({
			got: 1,
			orders: [{ lineKey: "o1:b1" }]
		});
		expect(got({ rejectedLines: ["o1:bluegear"] }, ...both)?.maybe?.lineKey).toBe("o1:b2");
	});
	it("doesn't spread it to a line of the same name when the exact line is still there", () => {
		const both = [line("Blue gear", "B-1"), line("Blue gear", "")];
		expect(got({ qty: 2, confirmedLine: "o1:bluegear" }, ...both)).toMatchObject({
			got: 1,
			orders: [{ lineKey: "o1:bluegear" }]
		});
		expect(got({ rejectedLines: ["o1:b1"] }, ...both)?.maybe?.lineKey).toBe("o1:bluegear");
	});
});

describe("matchRequests", () => {
	it("matches an exact part and vendor on a later order", () => {
		const m = matchRequests(
			[req({ id: "a", part: "wcp s060", ...wcp, requestedOn: "2026-12-12" })],
			FIXTURE_ORDERS
		);
		expect(m.get("a")).toEqual({ got: 1, want: 1, orders: [{ id: "o2", lineKey: line60 }] });
	});
	it("ignores an order dated before the request", () => {
		const m = matchRequests(
			[req({ id: "a", part: "WCP-S060", ...wcp, requestedOn: "2026-12-15" })],
			FIXTURE_ORDERS
		);
		expect(m.has("a")).toBe(false);
	});
	it("ignores an order with no date", () => {
		const o = { ...order("x", "2026-12-14", 1), date: null };
		expect(matchRequests([req({ id: "a", part: "WCP-S060", ...wcp })], [o]).has("a")).toBe(false);
	});
	it("serves the oldest request first and passes leftovers on", () => {
		const reqs = [
			req({ id: "new", part: "WCP-S060", ...wcp, qty: 2, requestedOn: "2026-12-05" }),
			req({ id: "old", part: "WCP-S060", ...wcp, qty: 2, requestedOn: "2026-12-02" })
		];
		const m = matchRequests(reqs, [order("o1", "2026-12-10", 3)]);
		expect(m.get("old")?.got).toBe(2);
		expect(m.get("new")?.got).toBe(1);
		expect(m.get("new")?.want).toBe(2);
	});
	it("gives got 1 of 2 when one was bought, then fills from the next order", () => {
		const r = [req({ id: "a", part: "WCP-S060", ...wcp, qty: 2 })];
		expect(matchRequests(r, [order("o1", "2026-12-10", 1)]).get("a")).toMatchObject({
			got: 1,
			want: 2
		});
		const m = matchRequests(r, [order("o1", "2026-12-10", 1), order("o2", "2026-12-12", 5)]);
		expect(m.get("a")).toMatchObject({ got: 2, want: 2 });
		expect(m.get("a")?.orders.map((o) => o.id)).toEqual(["o1", "o2"]);
	});
	it("does not match a part from the wrong vendor", () => {
		const r = req({ id: "a", part: "WCP-S060", vendor: "AndyMark" });
		expect(matchRequests([r], FIXTURE_ORDERS).has("a")).toBe(false);
	});
	it("matches vendors ignoring company endings", () => {
		const r = req({ id: "a", part: "WCP-S060", vendor: "West Coast Products, Inc." });
		expect(matchRequests([r], FIXTURE_ORDERS).get("a")?.got).toBe(1);
	});
	it("suggests a wording-only match but never counts it", () => {
		const r = req({
			id: "a",
			item: "neo motors",
			qty: 2,
			vendor: "REV Robotics",
			requestedOn: "2026-12-10"
		});
		const a = matchRequests([r], FIXTURE_ORDERS).get("a")!;
		expect(a.got).toBe(0);
		expect(a.want).toBe(2);
		expect(a.maybe).toEqual({
			lineKey: lineKey("o3", { sku: "REV-S652", name: "" }),
			name: "NEO Vortex brushless motor",
			sku: "REV-S652",
			orderId: "o3",
			qty: 2
		});
	});
	it("gives no suggestion to a request with a part number or link", () => {
		const base = { item: "neo motors", requestedOn: "2026-12-10" };
		expect(matchRequests([req({ id: "a", ...base, part: "NOPE" })], FIXTURE_ORDERS).has("a")).toBe(
			false
		);
		expect(
			matchRequests([req({ id: "b", ...base, url: "https://x.org/a" })], FIXTURE_ORDERS).has("b")
		).toBe(false);
	});
	it("never counts a rejected line, on any kind of match, but counts a later order's line", () => {
		const exact = req({
			id: "a",
			part: "WCP-S060",
			...wcp,
			rejectedLines: [lineKey("o1", { sku: "WCP-S060", name: "" })]
		});
		const orders = [order("o1", "2026-12-10", 2), order("o2", "2026-12-12", 2)];
		expect(matchRequests([exact], orders).get("a")?.orders).toEqual([
			{ id: "o2", lineKey: lineKey("o2", { sku: "WCP-S060", name: "" }) }
		]);
		const guess = req({
			id: "g",
			item: "neo motors",
			rejectedLines: [lineKey("o3", { sku: "REV-S652", name: "" })]
		});
		expect(matchRequests([{ ...guess, requestedOn: "2026-12-10" }], FIXTURE_ORDERS).has("g")).toBe(
			false
		);
		const confirmed = req({
			id: "c",
			item: "zzzzzz",
			confirmedLine: line60,
			rejectedLines: [line60],
			requestedOn: "2026-12-10"
		});
		expect(matchRequests([confirmed], FIXTURE_ORDERS).has("c")).toBe(false);
	});
	it("counts a confirmed line", () => {
		const r = req({
			id: "a",
			item: "spur gears",
			qty: 3,
			confirmedLine: line60,
			requestedOn: "2026-12-10"
		});
		expect(matchRequests([r], FIXTURE_ORDERS).get("a")).toEqual({
			got: 2,
			want: 3,
			orders: [{ id: "o2", lineKey: line60 }]
		});
	});
	it("lets requests marked ordered consume nothing", () => {
		const reqs = [
			req({
				id: "marked",
				part: "WCP-S060",
				...wcp,
				markedBy: "Jordan",
				requestedOn: "2026-12-02"
			}),
			req({ id: "open", part: "WCP-S060", ...wcp, requestedOn: "2026-12-03" })
		];
		const m = matchRequests(reqs, [order("o1", "2026-12-10", 1)]);
		expect(m.has("marked")).toBe(false);
		expect(m.get("open")?.got).toBe(1);
	});
	it("treats two lines of the same part in one order as one pool", () => {
		const o: OrderInput = {
			...order("o1", "2026-12-10", 2),
			lines: [
				{ key: "wcps060", name: "60T gear", sku: "WCP-S060", qty: 2 },
				{ key: "wcps060", name: "other", sku: "WCP-S060", qty: 3 }
			]
		};
		const one = matchRequests([req({ id: "a", part: "WCP-S060", ...wcp, qty: 4 })], [o]).get("a");
		expect(one).toMatchObject({ got: 4, want: 4 });
		expect(one?.orders).toHaveLength(1);
		const two = matchRequests(
			[
				req({ id: "a", part: "WCP-S060", ...wcp, qty: 1 }),
				req({ id: "b", part: "WCP-S060", ...wcp, qty: 4 })
			],
			[o]
		);
		expect(two.get("a")?.got).toBe(1);
		expect(two.get("b")?.got).toBe(4);
		const guess = matchRequests(
			[req({ id: "g", item: "60T gear", requestedOn: "2026-12-01" })],
			[o]
		).get("g");
		expect(guess?.maybe?.qty).toBe(5);
		expect(guess?.maybe?.name).toBe("60T gear");
	});
	it("serves requests made on the same day in the order given", () => {
		const o = order("o1", "2026-12-10", 1);
		const a = req({ id: "a", part: "WCP-S060", ...wcp });
		const b = req({ id: "b", part: "WCP-S060", ...wcp });
		expect(matchRequests([a, b], [o]).has("b")).toBe(false);
		expect(matchRequests([b, a], [o]).has("a")).toBe(false);
		expect(matchRequests([b, a], [o]).get("b")?.got).toBe(1);
	});
	it("may offer a new guess when the confirmed line no longer exists", () => {
		const r = req({
			id: "a",
			item: "neo motors",
			confirmedLine: "gone:line",
			requestedOn: "2026-12-10"
		});
		const m = matchRequests([r], FIXTURE_ORDERS).get("a");
		expect(m?.got).toBe(0);
		expect(m?.maybe?.orderId).toBe("o3");
	});
});
