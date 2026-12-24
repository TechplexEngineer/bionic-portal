import { describe, expect, it } from "vitest";
import {
	compactKey,
	normalizeText,
	orderKey,
	packSizes,
	scoreText,
	vendorKey,
	vendorNumbers,
	wordSimilarity
} from "./text";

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

it("finds pack sizes in names, and no other numbers", () => {
	const sizes = {
		"20-Pack R4-2RS Bearings": [20],
		"ARRIS Carbon Fiber Tubes (2PCS)": [2],
		"QWORK Cable Carrier Drag Chain, 4 Pack": [4],
		"Drill America #11 Cobalt Drill Bit (Pack of 12)": [12],
		"Washer, Packs of 1,000": [1000],
		"2 Stage Kit": [],
		"20T gear, 1/2 in hex": [],
		"Backpack 30L": []
	};
	for (const [name, found] of Object.entries(sizes)) expect(packSizes(name)).toEqual(found);
});

it("tells McMaster-Carr's own number from the purchase order", () => {
	const numbers = (order: string, po = "") => vendorNumbers("McMaster-Carr", order, po);
	const both = { orderNumber: "7146841", poNumber: "0127JSMITH" };
	expect(numbers("7146841", "0127JSMITH")).toEqual(both);
	expect(numbers("7146841-01", "0127JSMITH")).toEqual(both);
	expect(numbers("0127JSMITH")).toEqual({ orderNumber: "", poNumber: "0127JSMITH" });
	expect(vendorNumbers("The Thrifty Bot", "TTB1234567-01", "")).toEqual({
		orderNumber: "TTB1234567-01",
		poNumber: null
	});
	expect(vendorNumbers("The Thrifty Bot", "15579", "").orderNumber).toBe("TTB15579");
	expect(vendorNumbers("AndyMark", "15579", "").orderNumber).toBe("15579");
});
