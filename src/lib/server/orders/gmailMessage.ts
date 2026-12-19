// Turns a Gmail API message (format=full) into the fields the order importer needs.

export type GmailPart = {
	partId?: string;
	mimeType?: string;
	filename?: string;
	headers?: { name: string; value: string }[];
	body?: { attachmentId?: string; size?: number; data?: string };
	parts?: GmailPart[];
};

export type GmailMessage = {
	id: string;
	internalDate?: string;
	payload?: GmailPart;
};

export type ParsedAttachment = {
	attachmentId?: string;
	data?: string;
	filename: string;
	contentType: string;
	size: number;
};

export type ParsedMessage = {
	gmailId: string;
	from: string;
	subject: string;
	receivedAt: Date;
	bodyText: string;
	attachments: ParsedAttachment[];
	/** Set only for a text body Gmail left as an attachment (no inline text at all). */
	bodyAttachmentId: { plain: string | null; html: string | null };
};

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const KEPT_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export function decodeBase64Url(data: string): Uint8Array {
	const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function decodeText(data: string | undefined): string {
	if (!data) return "";
	return new TextDecoder().decode(decodeBase64Url(data));
}

const NAMED_ENTITIES = new Map<string, string>([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["nbsp", " "],
	["ndash", "\u2013"],
	["mdash", "\u2014"],
	["hellip", "\u2026"],
	["rsquo", "\u2019"],
	["lsquo", "\u2018"],
	["rdquo", "\u201d"],
	["ldquo", "\u201c"],
	["trade", "\u2122"],
	["reg", "\u00ae"],
	["copy", "\u00a9"],
	["euro", "\u20ac"],
	["pound", "\u00a3"],
	["bull", "\u2022"],
	["times", "\u00d7"],
	["deg", "\u00b0"],
	["frac12", "\u00bd"]
]);

function decodeEntities(text: string): string {
	// Bounded lengths keep the match linear on input like "&&&&" or "&aaaa...".
	return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z0-9]{2,8});/gi, (whole, body: string) => {
		if (body[0] === "#") {
			const code =
				body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
			try {
				return String.fromCodePoint(code);
			} catch {
				return whole;
			}
		}
		return NAMED_ENTITIES.get(body.toLowerCase()) ?? whole;
	});
}

export const MAX_HTML_CHARS = 1_000_000;
const SKIPPED = new Set(["style", "script", "head"]);
const LINE_BREAK = new Set([
	"p",
	"div",
	"tr",
	"li",
	"ul",
	"ol",
	"table",
	"section",
	"article",
	"header",
	"footer",
	"blockquote",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6"
]);

/**
 * One forward scan. Every search uses indexOf from the current position, and a search that finds
 * nothing is remembered, so unclosed input runs to the end instead of being rescanned.
 */
export function htmlToText(input: string): string {
	const html = input.length > MAX_HTML_CHARS ? input.slice(0, MAX_HTML_CHARS) : input;
	const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase());
	const out: string[] = [];
	// Innermost open table or cell: a block tag inside a plain cell must not split the row.
	const stack: ("table" | "cell")[] = [];
	const noCloser = new Set<string>();
	let noTagEnd = false;
	let noCommentEnd = false;
	let i = 0;
	const n = html.length;

	const closeBlock = () => out.push(stack[stack.length - 1] === "cell" ? " " : "\n");
	const popTo = (kind: "table" | "cell") => {
		const at = stack.lastIndexOf(kind);
		if (at >= 0) stack.length = at;
	};

	while (i < n) {
		const lt = html.indexOf("<", i);
		const textEnd = lt < 0 ? n : lt;
		if (textEnd > i) out.push(html.slice(i, textEnd).replace(/\s+/g, " "));
		if (lt < 0) break;
		i = lt;

		if (html.startsWith("<!--", i)) {
			if (noCommentEnd) break;
			const end = html.indexOf("-->", i + 4);
			if (end < 0) break;
			i = end + 3;
			continue;
		}

		const closing = html[i + 1] === "/";
		let j = i + (closing ? 2 : 1);
		const nameStart = j;
		while (j < n && /[a-z0-9]/i.test(html[j])) j++;
		if (j === nameStart || !/[a-z]/i.test(html[nameStart])) {
			out.push("<"); // a stray "<" is text
			i++;
			continue;
		}
		const name = lower.slice(nameStart, j);

		if (noTagEnd) break;
		const gt = html.indexOf(">", j);
		if (gt < 0) {
			noTagEnd = true;
			break;
		}
		i = gt + 1;

		if (!closing && SKIPPED.has(name)) {
			if (noCloser.has(name)) break;
			const close = lower.indexOf(`</${name}`, i);
			if (close < 0) {
				noCloser.add(name);
				break;
			}
			const closeEnd = html.indexOf(">", close);
			if (closeEnd < 0) break;
			i = closeEnd + 1;
			continue;
		}

		if (name === "br") out.push("\n");
		else if (name === "td" || name === "th") {
			if (closing) {
				popTo("cell");
				out.push(" | ");
			} else {
				if (stack[stack.length - 1] === "cell") stack.pop();
				stack.push("cell");
			}
		} else if (name === "table") {
			if (closing) {
				popTo("table");
				closeBlock();
			} else {
				if (stack[stack.length - 1] === "cell") out.push("\n");
				stack.push("table");
			}
		} else if (name === "tr" && !closing) {
			if (stack[stack.length - 1] === "cell") stack.pop();
		} else if (closing && LINE_BREAK.has(name)) {
			if (name === "tr" && stack[stack.length - 1] === "cell") stack.pop();
			closeBlock();
		}
	}

	return decodeEntities(out.join(""))
		.split("\n")
		.map((line) =>
			line
				.replace(/[ \t\u00a0]+/g, " ")
				.trim()
				.replace(/(^| )\|$/, "")
		)
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

// Gmail normally returns decoded header text; this covers raw RFC 2047 words when it does not.
function decodeWords(value: string): string {
	return value
		.replace(/(\?=)\s+(=\?)/g, "$1$2")
		.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (whole, enc: string, text: string) => {
			try {
				if (enc.toLowerCase() === "b") return new TextDecoder().decode(decodeBase64Url(text));
				const bytes = [...text.replace(/_/g, " ").matchAll(/=([0-9a-f]{2})|(.)/gis)].flatMap((m) =>
					m[1] ? [parseInt(m[1], 16)] : [...new TextEncoder().encode(m[2])]
				);
				return new TextDecoder().decode(new Uint8Array(bytes));
			} catch {
				return whole;
			}
		});
}

function header(part: GmailPart | undefined, name: string): string {
	const lower = name.toLowerCase();
	const value = part?.headers?.find((h) => h.name.toLowerCase() === lower)?.value ?? "";
	return decodeWords(value);
}

function isPdfName(filename: string) {
	return /\.pdf$/i.test(filename);
}

function attachmentType(part: GmailPart): string | null {
	const type = (part.mimeType ?? "").toLowerCase().split(";")[0].trim();
	if (KEPT_TYPES.has(type)) return type;
	if (type === "application/octet-stream" && isPdfName(part.filename ?? ""))
		return "application/pdf";
	return null;
}

function isInline(part: GmailPart): boolean {
	const disposition = header(part, "Content-Disposition").toLowerCase();
	if (disposition.startsWith("attachment")) return false;
	if (disposition.startsWith("inline")) return true;
	return header(part, "Content-ID") !== "";
}

export function parseMessage(message: GmailMessage): ParsedMessage {
	const root = message.payload;
	const plain: string[] = [];
	const html: string[] = [];
	let plainAttachmentId: string | null = null;
	let htmlAttachmentId: string | null = null;
	const attachments: ParsedAttachment[] = [];

	const walk = (part: GmailPart) => {
		const type = (part.mimeType ?? "").toLowerCase();
		const filename = part.filename ?? "";
		if (filename) {
			const contentType = attachmentType(part);
			const size = part.body?.size ?? 0;
			const hasContent = !!(part.body?.attachmentId || part.body?.data);
			const inlineImage = contentType !== "application/pdf" && isInline(part);
			if (contentType && hasContent && size <= MAX_ATTACHMENT_BYTES && !inlineImage) {
				const kept: ParsedAttachment = { filename, contentType, size };
				if (part.body?.attachmentId) kept.attachmentId = part.body.attachmentId;
				else kept.data = part.body?.data;
				attachments.push(kept);
			}
		} else if (type === "text/plain" && part.body?.data) {
			plain.push(decodeText(part.body.data));
		} else if (type === "text/html" && part.body?.data) {
			html.push(decodeText(part.body.data));
		} else if (type === "text/plain" && part.body?.attachmentId) {
			plainAttachmentId ??= part.body.attachmentId;
		} else if (type === "text/html" && part.body?.attachmentId) {
			htmlAttachmentId ??= part.body.attachmentId;
		}
		for (const child of part.parts ?? []) walk(child);
	};
	if (root) walk(root);

	const plainText = plain.join("\n").trim();
	const bodyText = plainText || html.map(htmlToText).join("\n").trim();

	const internal = Number(message.internalDate);
	let receivedAt =
		Number.isFinite(internal) && message.internalDate ? new Date(internal) : new Date(NaN);
	if (Number.isNaN(receivedAt.getTime())) receivedAt = new Date(header(root, "Date"));
	if (Number.isNaN(receivedAt.getTime())) receivedAt = new Date();

	return {
		gmailId: message.id,
		from: header(root, "From"),
		subject: header(root, "Subject"),
		receivedAt,
		bodyText,
		bodyAttachmentId: {
			plain: bodyText ? null : plainAttachmentId,
			html: bodyText ? null : htmlAttachmentId
		},
		attachments
	};
}
