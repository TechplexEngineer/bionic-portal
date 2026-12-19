import { describe, expect, it } from "vitest";
import {
	ago,
	daysBetween,
	formatCents,
	localDate,
	parseMoney,
	shortDate,
	today,
	trackingUrl,
	weekdayDate
} from "./format";

describe("format", () => {
	it("formats cents", () => {
		expect(formatCents(123450)).toBe("$1,234.50");
		expect(formatCents(0)).toBe("$0.00");
		expect(formatCents(-500)).toBe("-$5.00");
	});
	it("parses money to cents", () => {
		expect(parseMoney("$0.1234")).toBe(12.34);
		expect(parseMoney("")).toBeNull();
		expect(parseMoney("(5.00)")).toBe(-500);
		expect(parseMoney("1,234.5")).toBe(123450);
		expect(parseMoney("abc")).toBeNull();
		expect(parseMoney("-3")).toBe(-300);
		expect(parseMoney("1.2.3")).toBeNull();
	});
	it("uses the New York day", () => {
		expect(localDate(new Date("2026-12-18T03:00:00Z"))).toBe("2026-12-17");
		expect(today(new Date("2026-07-04T02:00:00Z"))).toBe("2026-07-03");
	});
	it("writes short dates", () => {
		expect(shortDate("2026-12-17", "2026-12-18")).toBe("Dec 17");
		expect(shortDate("2025-12-17", "2026-12-18")).toBe("Dec 17, 2025");
		expect(weekdayDate("2026-12-21", "2026-12-18")).toBe("Mon, Dec 21");
	});
	it("says how long ago", () => {
		expect(daysBetween("2026-12-01", "2026-12-18")).toBe(17);
		expect(ago("2026-12-18", "2026-12-18")).toBe("Today");
		expect(ago("2026-12-17", "2026-12-18")).toBe("Yesterday");
		expect(ago("2026-12-14", "2026-12-18")).toBe("4 days ago");
		expect(ago("2026-11-16", "2026-12-18")).toBe("5 weeks ago");
		expect(ago("2026-02-09", "2026-12-18")).toBe("10 months ago");
	});
	it("builds tracking links", () => {
		expect(trackingUrl("UPS", "1Z999AA10123456784")).toBe(
			"https://www.ups.com/track?tracknum=1Z999AA10123456784"
		);
		expect(trackingUrl("fedex", "0000 1")).toBe(
			"https://www.fedex.com/fedextrack/?trknbr=0000%201"
		);
		expect(trackingUrl("USPS", "94")).toContain("tools.usps.com");
		expect(trackingUrl("DHL", "123")).toContain("dhl.com");
		expect(trackingUrl("Pigeon", "123")).toBeNull();
		expect(trackingUrl("UPS", " ")).toBeNull();
	});
});
