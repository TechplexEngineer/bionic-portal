import { describe, expect, it } from "vitest";
import { bareAddress, forwardedSender, matchVendorByAddress, parseSources } from "./vendorMatch";

const vendors = [
	{ id: "am", emailSources: "andymark.com" },
	{ id: "dk", emailSources: "orders@digikey.com, @mouser.com" },
	{ id: "wcp", emailSources: "store@wcproducts.com\nsupport@wcproducts.net" }
];

describe("parseSources", () => {
	it("splits on commas, semicolons, spaces and lines, lowercases and tidies", () => {
		expect(parseSources(" Orders@DigiKey.com, @mouser.com;<a@b.co>\n\nandymark.com ")).toEqual([
			"orders@digikey.com",
			"mouser.com",
			"a@b.co",
			"andymark.com"
		]);
		expect(parseSources("")).toEqual([]);
	});
});

describe("matchVendorByAddress", () => {
	it("matches a domain and its subdomains", () => {
		expect(matchVendorByAddress("sales@andymark.com", vendors)?.id).toBe("am");
		expect(matchVendorByAddress("no-reply@mail.andymark.com", vendors)?.id).toBe("am");
		expect(matchVendorByAddress("x@MOUSER.com", vendors)?.id).toBe("dk");
	});

	it("does not match a longer domain or a look-alike", () => {
		expect(matchVendorByAddress("x@notandymark.com", vendors)).toBeNull();
		expect(matchVendorByAddress("x@andymark.com.evil.io", vendors)).toBeNull();
	});

	it("matches a full address only exactly", () => {
		expect(matchVendorByAddress("orders@digikey.com", vendors)?.id).toBe("dk");
		expect(matchVendorByAddress("other@digikey.com", vendors)).toBeNull();
		expect(matchVendorByAddress("store@wcproducts.com", vendors)?.id).toBe("wcp");
	});

	it("reads a display-name address", () => {
		expect(matchVendorByAddress('"AndyMark" <sales@andymark.com>', vendors)?.id).toBe("am");
		expect(matchVendorByAddress("nonsense", vendors)).toBeNull();
		expect(matchVendorByAddress("a@evil.com@andymark.com", vendors)).toBeNull();
	});

	it("prefers the longest matching domain whatever the vendor order", () => {
		const wide = { id: "wide", emailSources: "shop.com" };
		const narrow = { id: "narrow", emailSources: "orders.shop.com" };
		for (const list of [
			[wide, narrow],
			[narrow, wide]
		]) {
			expect(matchVendorByAddress("a@orders.shop.com", list)?.id).toBe("narrow");
			expect(matchVendorByAddress("a@mail.orders.shop.com", list)?.id).toBe("narrow");
			expect(matchVendorByAddress("a@shop.com", list)?.id).toBe("wide");
		}
	});

	it("prefers a full-address match over a domain match", () => {
		const both = [
			{ id: "domain", emailSources: "shop.com" },
			{ id: "exact", emailSources: "orders@shop.com" }
		];
		expect(matchVendorByAddress("orders@shop.com", both)?.id).toBe("exact");
	});
});

describe("forwardedSender", () => {
	it("finds the From line inside a forwarded block", () => {
		const body = [
			"FYI",
			"",
			"---------- Forwarded message ---------",
			"From: AndyMark <sales@AndyMark.com>",
			"Date: Mon, Dec 14",
			"Subject: Order 1"
		].join("\n");
		expect(forwardedSender(body)).toBe("sales@andymark.com");
	});

	it("handles quoted forwards and a bare address", () => {
		expect(forwardedSender("Begin forwarded message:\n\n> From: store@wcproducts.com\n")).toBe(
			"store@wcproducts.com"
		);
	});

	it("ignores a From line outside a forwarded block", () => {
		expect(forwardedSender("From: a@b.com\nhello")).toBeNull();
		expect(forwardedSender("---------- Forwarded message ---------\nno sender here")).toBeNull();
	});
});

describe("bareAddress", () => {
	it("takes the address in brackets, not one in the display name", () => {
		expect(bareAddress('"a@x.com via Parts" <Orders@REVrobotics.com>')).toBe(
			"orders@revrobotics.com"
		);
		expect(bareAddress("Orders@x.com")).toBe("orders@x.com");
		expect(bareAddress("no address")).toBeNull();
	});
});
