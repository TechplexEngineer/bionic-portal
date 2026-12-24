import { describe, expect, it } from "vitest";
import { cleanHtml, isBlankHtml, normalizeLink } from "./html";

describe("cleanHtml", () => {
	it("keeps the formatting the editor offers", () => {
		const html =
			"<h3>Hi</h3><p><b>a</b> <i>b</i> <u>c</u><br></p><ul><li>d</li></ul><ol><li>e</li></ol>";
		expect(cleanHtml(html)).toBe(html);
	});

	it("removes scripts, handlers, images, styles and unknown tags", () => {
		expect(
			cleanHtml(
				'<p onclick="x()" style="color:red">a<script>alert(1)</script><img src=x onerror=x()><font>b</font></p><style>p{}</style><iframe src="x">y</iframe>'
			)
		).toBe("<p>ab</p>");
		expect(cleanHtml("<svg><p>x</p></svg><!-- c -->ok")).toBe("ok");
	});

	it("escapes text, including markup hidden in entities", () => {
		expect(cleanHtml("&lt;script&gt;alert(1)&lt;/script&gt; &amp; <3")).toBe(
			"&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;3"
		);
	});

	it("closes tags that were left open", () => {
		expect(cleanHtml("<div><b>a")).toBe("<div><b>a</b></div>");
		expect(cleanHtml("a</div></p>")).not.toContain("</div>");
	});

	it("drops the empty paragraphs an editor leaves around a list", () => {
		expect(cleanHtml("<p><ul><li>a</li></ul></p>")).toBe("<ul><li>a</li></ul>");
	});

	it("keeps safe links only", () => {
		expect(cleanHtml('<a href="https://a.org/?x=1&amp;y=%22" onclick="x()">a</a>')).toBe(
			'<a href="https://a.org/?x=1&amp;y=%22" target="_blank" rel="noopener noreferrer">a</a>'
		);
		for (const href of [
			"javascript:alert(1)",
			" JaVaScRiPt:alert(1)",
			"java\nscript:alert(1)",
			"data:text/html,x"
		]) {
			expect(cleanHtml(`<a href="${href}">a</a>`)).toBe("a");
		}
	});

	it("turns pasted bold and italic styles into tags", () => {
		expect(
			cleanHtml(
				'<b style="font-weight:normal"><span style="font-weight:700;font-style:italic">a</span><span style="font-weight:400">b</span></b>'
			)
		).toBe("<b><i>a</i></b>b");
	});

	it("gives the same result when cleaned twice", () => {
		const once = cleanHtml('<p>a &amp; b <a href="example.com/x">c</a></p>');
		expect(cleanHtml(once)).toBe(once);
	});
});

describe("normalizeLink", () => {
	it("adds what was left out and refuses the rest", () => {
		expect(normalizeLink("team4909.org")).toBe("https://team4909.org/");
		expect(normalizeLink("a@example.org")).toBe("mailto:a@example.org");
		expect(normalizeLink("ftp://example.org")).toBeNull();
		expect(normalizeLink("not a link")).toBeNull();
	});
});

it("knows when a message has nothing in it", () => {
	expect(isBlankHtml("<p><br></p><p>\u00a0</p>")).toBe(true);
	expect(isBlankHtml("<p>a</p>")).toBe(false);
});
