import { Parser } from "htmlparser2";

export const MAX_BODY_CHARS = 100_000;

const KEPT = new Set("p div br b strong i em u s h1 h2 h3 h4 ul ol li a blockquote hr".split(" "));
const VOID = new Set(["br", "hr"]);
const DROPPED_WITH_CONTENT = new Set(
	"head title style script iframe object svg math template noscript textarea select".split(" ")
);

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/** A link that is safe to send, or null. Adds https:// or mailto: when it was left out. */
export function normalizeLink(value: string): string | null {
	const typed = value.trim();
	if (!typed || /\s/.test(typed)) return null;
	const link = /^[^/@:]+@[^/@:]+\.[^/@:]+$/.test(typed)
		? `mailto:${typed}`
		: /^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed)
			? typed
			: `https://${typed}`;
	try {
		const url = new URL(link);
		return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
	} catch {
		return null;
	}
}

/**
 * Keeps only basic formatting and safe links. Everything the portal stores, shows or emails goes
 * through this, and so does pasted text, so the editor shows what will be sent.
 */
export function cleanHtml(input: string): string {
	let output = "";
	let dropping = 0;
	// What to write when each open tag closes; "" for a tag that was left out.
	const closers: string[] = [];

	const parser = new Parser({
		onopentag(name, attributes) {
			if (DROPPED_WITH_CONTENT.has(name)) dropping++;
			let closer = "";
			if (dropping === 0) {
				const style = (attributes.style ?? "").toLowerCase();
				if (name === "a") {
					const href = normalizeLink(attributes.href ?? "");
					if (href) {
						output += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">`;
						closer = "</a>";
					}
				} else if (name === "span" || (name === "b" && style.includes("font-weight"))) {
					// Google Docs and Word paste bold and italic as styles.
					const tags = [];
					if (/font-weight:\s*(bold|[6-9]00)/.test(style)) tags.push("b");
					if (/font-style:\s*italic/.test(style)) tags.push("i");
					if (/text-decoration[^;]*underline/.test(style)) tags.push("u");
					output += tags.map((tag) => `<${tag}>`).join("");
					closer = tags
						.reverse()
						.map((tag) => `</${tag}>`)
						.join("");
				} else if (KEPT.has(name)) {
					output += `<${name}>`;
					if (!VOID.has(name)) closer = `</${name}>`;
				}
			}
			closers.push(closer);
		},
		ontext(text) {
			if (dropping === 0) output += escapeHtml(text);
		},
		onclosetag(name) {
			output += closers.pop() ?? "";
			if (DROPPED_WITH_CONTENT.has(name)) dropping--;
		}
	});
	parser.write(input);
	parser.end();
	// Editors wrap lists in a paragraph, which isn't valid and leaves empty ones around the list.
	return output.replace(/<p><\/p>/g, "").trim();
}

/** True when cleaned HTML has nothing to read in it. */
export function isBlankHtml(html: string): boolean {
	return html.replace(/<[^>]*>|&nbsp;|\s/g, "") === "";
}
