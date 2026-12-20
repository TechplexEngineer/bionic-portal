import { describe, expect, it } from "vitest";
import { FIXTURE_PARTS } from "./fixture";
import { highlight, searchParts } from "./search";

const names = (q: string) => searchParts(q, FIXTURE_PARTS).map((r) => r.part.name);

describe("searchParts", () => {
	it("finds a 20DP gear first despite typos or spacing", () => {
		for (const q of ["20DP gaer", "20 dp gear"]) {
			expect(names(q)[0]).toContain("20DP");
			expect(names(q)[0]).toContain("gear");
		}
	});
	it("finds Kraken from a misspelling", () => {
		expect(names("kracken")).toEqual(["Kraken X60 brushless motor"]);
	});
	it("finds nothing for nonsense or empty text", () => {
		expect(names("zzzz")).toEqual([]);
		expect(names("   ")).toEqual([]);
	});
	it("puts the most recently bought first among equal scores", () => {
		const r = searchParts("20t 20dp", FIXTURE_PARTS);
		expect(r[0].part.sku).toBe("WCP-S020");
		expect(r[0].score).toBeGreaterThanOrEqual(0.5);
	});
	it("keeps purchases newest first", () => {
		const g20 = FIXTURE_PARTS.find((p) => p.sku === "WCP-S020")!;
		expect(g20.purchases.map((p) => p.date)).toEqual(["2026-12-14", "2026-10-14"]);
	});
});

describe("highlight", () => {
	it("marks matching words and keeps the name intact", () => {
		const name = '60T 20DP spur gear, 1/2" hex bore';
		const parts = highlight(name, "20 dp gaer");
		expect(parts.map((p) => p.text).join("")).toBe(name);
		expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["20DP", "gear"]);
	});
	it("marks nothing for an empty query", () => {
		expect(highlight("Kraken X60", "").some((p) => p.hit)).toBe(false);
	});
});
