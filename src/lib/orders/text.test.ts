import { describe, expect, it } from "vitest";
import { compactKey, normalizeText, orderKey, scoreText, vendorKey, wordSimilarity } from "./text";

describe("text rules", () => {
	it("normalizes units and punctuation", () => {
		expect(normalizeText("20 DP Gear")).toBe("20dp gear");
		expect(normalizeText("20-tooth gear")).toBe("20t gear");
		expect(normalizeText("12 AWG, red")).toBe("12awg red");
	});
	it("scores words", () => {
		expect(wordSimilarity("gear", "gears")).toBe(1);
		expect(wordSimilarity("gea", "gear")).toBe(0.88);
		expect(wordSimilarity("kracken", "kraken")).toBeGreaterThan(0.6);
		expect(wordSimilarity("zzzz", "gear")).toBe(0);
		expect(wordSimilarity("20dp", "20dq")).toBe(0);
	});
	it("scores text against a haystack", () => {
		expect(scoreText("", "gear")).toBe(0);
		expect(scoreText("neo motors", "NEO Vortex brushless motor")).toBeGreaterThan(0.9);
	});
	it("builds comparison keys", () => {
		expect(compactKey("WCP-S 060!")).toBe("wcps060");
		expect(vendorKey("AndyMark, Inc.")).toBe("andymark");
		expect(vendorKey("Tesco")).toBe("tesco");
		expect(vendorKey("Co")).toBe("co");
		expect(orderKey("AndyMark, Inc.", "#S-1013")).toBe(orderKey("andymark", "s1013"));
		expect(orderKey("AndyMark", null)).toBeNull();
		expect(orderKey("AndyMark", "  # ")).toBeNull();
		expect(orderKey("AndyMark", "S-1013")).not.toBe(orderKey("REV Robotics", "S-1013"));
	});
});
