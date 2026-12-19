import { describe, expect, it } from "vitest";
import {
	ago,
	checkedText,
	daysBetween,
	formatCents,
	formatUnitPrice,
	localDate,
	parseMoney,
	shortDate,
	startOfDay,
	today,
	trackingUrl,
	weekdayDate
} from "./format";

describe("format", () => {
	it("knows when a New York day starts, in winter, in summer and when clocks change", () => {
		expect(startOfDay("2026-12-18").toISOString()).toBe("2026-12-18T05:00:00.000Z");
		expect(startOfDay("2026-07-01").toISOString()).toBe("2026-07-01T04:00:00.000Z");
		expect(startOfDay("2026-03-08").toISOString()).toBe("2026-03-08T05:00:00.000Z");
		expect(startOfDay("2026-11-01").toISOString()).toBe("2026-11-01T04:00:00.000Z");
	});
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
	it("reads amounts that name US dollars, and no other currency", () => {
		expect(parseMoney("97.07 USD")).toBe(9707);
		expect(parseMoney("$1,546.39 USD")).toBe(154639);
		expect(parseMoney("USD 12.50")).toBe(1250);
		expect(parseMoney("US$12.50")).toBe(1250);
		expect(parseMoney("-$3.00 USD")).toBe(-300);
		expect(parseMoney("USD")).toBeNull();
		expect(parseMoney("12.50 CAD")).toBeNull();
		expect(parseMoney("CA$12.50")).toBeNull();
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
	it("keeps the extra digits of a price below a cent", () => {
		expect(formatUnitPrice(1399)).toBe("$13.99");
		expect(formatUnitPrice(12.34)).toBe("$0.1234");
		expect(formatUnitPrice(120000.5)).toBe("$1,200.005");
	});
	it("says when Gmail was last checked", () => {
		const now = new Date("2026-12-18T17:00:00Z");
		const before = (minutes: number) => checkedText(new Date(now.getTime() - minutes * 6e4), now);
		expect(checkedText(null, now)).toBe("Gmail not checked yet");
		expect(before(0.5)).toBe("Gmail checked just now");
		expect(before(-1)).toBe("Gmail checked just now");
		expect(before(12)).toBe("Gmail checked 12 min ago");
		expect(before(60)).toBe("Gmail checked 1 hour ago");
		expect(before(60 * 23)).toBe("Gmail checked 23 hours ago");
		expect(before(60 * 24)).toBe("Gmail checked 1 day ago");
		expect(before(60 * 72)).toBe("Gmail checked 3 days ago");
	});
});
