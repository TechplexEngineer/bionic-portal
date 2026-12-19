import { describe, expect, it } from "vitest";
import { htmlToText, parseMessage, type GmailPart } from "./gmailMessage";

const b64 = (s: string) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(s)))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
const text = (mimeType: string, s: string): GmailPart => ({ mimeType, body: { data: b64(s) } });
const file = (
	filename: string,
	mimeType: string,
	extra: Partial<GmailPart> = {},
	size = 1000
): GmailPart => ({ filename, mimeType, body: { attachmentId: `att-${filename}`, size }, ...extra });
const message = (payload: GmailPart, internalDate = "1766102400000") => ({
	id: "m1",
	internalDate,
	payload: {
		...payload,
		headers: [
			{ name: "From", value: "Shop <shop@example.com>" },
			{ name: "Subject", value: "Your order é ✓" },
			...(payload.headers ?? [])
		]
	}
});

describe("parseMessage", () => {
	it("walks nested multipart and prefers text/plain", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/mixed",
				parts: [
					{
						mimeType: "multipart/alternative",
						parts: [text("text/plain", "Plain body ✓"), text("text/html", "<p>Html body</p>")]
					},
					file("invoice.pdf", "application/pdf")
				]
			})
		);
		expect(parsed.bodyText).toBe("Plain body ✓");
		expect(parsed.subject).toBe("Your order é ✓");
		expect(parsed.from).toBe("Shop <shop@example.com>");
		expect(parsed.gmailId).toBe("m1");
		expect(parsed.receivedAt.toISOString()).toBe("2025-12-19T00:00:00.000Z");
		expect(parsed.attachments).toEqual([
			{
				attachmentId: "att-invoice.pdf",
				filename: "invoice.pdf",
				contentType: "application/pdf",
				size: 1000
			}
		]);
	});

	it("converts html when there is no plain text", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/alternative",
				parts: [
					text(
						"text/html",
						"<html><head><title>x</title><style>p{}</style></head><body><p>Hello&nbsp;&amp; welcome</p>" +
							"<table><tr><td>Qty</td><td>2</td></tr></table><script>bad()</script></body></html>"
					)
				]
			})
		);
		expect(parsed.bodyText).toBe("Hello & welcome\nQty | 2");
		expect(htmlToText("a<br>b &#65;&#x42; &lt;")).toBe("a\nb AB <");
	});

	it("finds an attachment inside a forwarded message", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/mixed",
				parts: [
					text("text/plain", "see attached"),
					{
						mimeType: "message/rfc822",
						filename: "forwarded.eml",
						body: { size: 10 },
						parts: [{ mimeType: "multipart/mixed", parts: [file("receipt.png", "image/png")] }]
					}
				]
			})
		);
		expect(parsed.attachments.map((a) => a.filename)).toEqual(["receipt.png"]);
	});

	it("treats a .pdf named octet-stream as a PDF", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/mixed",
				parts: [
					file("quote.PDF", "application/octet-stream"),
					file("data.bin", "application/octet-stream"),
					file("notes.zip", "application/zip")
				]
			})
		);
		expect(parsed.attachments).toEqual([
			{
				attachmentId: "att-quote.PDF",
				filename: "quote.PDF",
				contentType: "application/pdf",
				size: 1000
			}
		]);
	});

	it("skips logos, oversize files and unnamed parts, keeps small inline data", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/related",
				parts: [
					text("text/plain", "hi"),
					file("logo.png", "image/png", {
						headers: [
							{ name: "Content-Disposition", value: 'inline; filename="logo.png"' },
							{ name: "Content-ID", value: "<logo>" }
						]
					}),
					file("cid.jpg", "image/jpeg", { headers: [{ name: "Content-ID", value: "<c>" }] }),
					file("huge.pdf", "application/pdf", {}, 10 * 1024 * 1024 + 1),
					{ mimeType: "image/png", body: { attachmentId: "x", size: 5 } },
					file("photo.jpg", "image/jpeg", {
						body: { data: b64("jpegbytes"), size: 9 },
						headers: [{ name: "Content-Disposition", value: "attachment" }]
					})
				]
			})
		);
		expect(parsed.attachments).toEqual([
			{ data: b64("jpegbytes"), filename: "photo.jpg", contentType: "image/jpeg", size: 9 }
		]);
	});

	it("decodes encoded subject words and falls back to the Date header", () => {
		const parsed = parseMessage({
			id: "m2",
			payload: {
				mimeType: "text/plain",
				body: { data: b64("x") },
				headers: [
					{
						name: "subject",
						value: "=?UTF-8?B?" + btoa("Caf\u00c3\u00a9").replace(/=+$/, "") + "?="
					},
					{ name: "Date", value: "Fri, 19 Dec 2025 10:00:00 +0000" }
				]
			}
		});
		expect(parsed.subject).toBe("Caf\u00e9");
		expect(parsed.receivedAt.toISOString()).toBe("2025-12-19T10:00:00.000Z");
	});
});

describe("htmlToText tables and whitespace", () => {
	it("keeps indented table rows on one line each", () => {
		const html = `<table>
	<tr>
		<td>Qty</td>
		<td>2</td>
		<td>$4.00</td>
	</tr>
	<tr>
		<td>Resistor
			10k</td>
		<td>5</td>
		<td>$0.50</td>
	</tr>
</table>`;
		expect(htmlToText(html)).toBe("Qty | 2 | $4.00\nResistor 10k | 5 | $0.50");
	});

	it("keeps simple cells with block tags on one line and unwraps source line breaks", () => {
		expect(htmlToText("<table><tr><td><p>Qty</p></td><td><div>2</div></td></tr></table>")).toBe(
			"Qty | 2"
		);
		expect(htmlToText("<p>Your order\n   has shipped</p><p>Thanks</p>")).toBe(
			"Your order has shipped\nThanks"
		);
	});

	it("keeps rows of a table nested inside a layout cell on their own lines", () => {
		const html = `<table><tr><td><p>Hi</p><table><tr><td>A</td><td>1</td></tr><tr><td>B</td><td>2</td></tr></table></td></tr></table>`;
		expect(htmlToText(html)).toBe("Hi\nA | 1\nB | 2");
	});

	it("does not decode inherited property names and knows common entities", () => {
		expect(htmlToText("&constructor; &__proto__; &toString;")).toBe(
			"&constructor; &__proto__; &toString;"
		);
		expect(
			htmlToText(
				"&rsquo;&lsquo;&rdquo;&ldquo;&trade;&reg;&copy;&euro;&pound;&hellip;&bull;&times;&deg;&frac12;"
			)
		).toBe("\u2019\u2018\u201d\u201c\u2122\u00ae\u00a9\u20ac\u00a3\u2026\u2022\u00d7\u00b0\u00bd");
	});
});

describe("htmlToText hostile input", () => {
	it.each(["<", "<!--", "<head ", "<style>", "&", "<td>", "<script", "<a "])(
		"handles 500 KB of %s quickly",
		(unit) => {
			const html = unit.repeat(Math.ceil(500_000 / unit.length));
			const start = performance.now();
			htmlToText(html);
			expect(performance.now() - start).toBeLessThan(1000);
		}
	);

	it("runs unclosed comments and style blocks to the end, and caps its input", () => {
		expect(htmlToText("a<!-- never closed b")).toBe("a");
		expect(htmlToText("a<style>p{} never closed")).toBe("a");
		expect(htmlToText("a" + "b".repeat(1_100_000)).length).toBe(1_000_000);
	});
});

describe("parseMessage extras", () => {
	it("falls back to the current time without any usable date", () => {
		const before = Date.now();
		const parsed = parseMessage({
			id: "m",
			payload: { mimeType: "text/plain", body: { data: b64("x") }, headers: [] }
		});
		expect(parsed.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
		expect(Number.isNaN(parsed.receivedAt.getTime())).toBe(false);
		const bad = parseMessage({
			id: "m",
			internalDate: "nope",
			payload: { mimeType: "text/plain", headers: [{ name: "Date", value: "garbage" }] }
		});
		expect(Number.isNaN(bad.receivedAt.getTime())).toBe(false);
	});

	it("exposes text bodies that are only attachments", () => {
		const parsed = parseMessage(
			message({
				mimeType: "multipart/alternative",
				parts: [
					{ mimeType: "text/plain", body: { attachmentId: "bodyP", size: 99 } },
					{ mimeType: "text/html", body: { attachmentId: "bodyH", size: 99 } }
				]
			})
		);
		expect(parsed.bodyText).toBe("");
		expect(parsed.bodyAttachmentId).toEqual({ plain: "bodyP", html: "bodyH" });
		const inline = parseMessage(
			message({
				mimeType: "multipart/alternative",
				parts: [
					text("text/plain", "hello"),
					{ mimeType: "text/html", body: { attachmentId: "bodyH" } }
				]
			})
		);
		expect(inline.bodyAttachmentId).toEqual({ plain: null, html: null });
	});
});
