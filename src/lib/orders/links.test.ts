import { describe, expect, it } from "vitest";
import { WCP, readLink } from "./links";

describe("readLink", () => {
	it("refuses anything that is not a web link", () => {
		expect(readLink("javascript:alert(1)")).toBeNull();
		expect(readLink("ftp://example.com/file")).toBeNull();
		expect(readLink("blue threadlocker please")).toBeNull();
		expect(readLink("")).toBeNull();
	});
	it("knows the shops", () => {
		const l = readLink("https://wcproducts.com/products/spur-gears");
		expect(l).toEqual({
			url: "https://wcproducts.com/products/spur-gears",
			vendor: WCP,
			name: "spur gears"
		});
		expect(WCP).toBe("West Coast Products");
		expect(readLink("www.amazon.com/dp/B000")?.vendor).toBe("Amazon");
		expect(readLink("https://shop.revrobotics.com/x")?.vendor).toBe("REV Robotics");
	});
	it("falls back to the host", () => {
		expect(readLink("https://example.org/")).toEqual({
			url: "https://example.org/",
			vendor: "example.org",
			name: "Item from example.org"
		});
	});
});
