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

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "\u2013",
	mdash: "\u2014",
	hellip: "\u2026",
	copy: "\u00a9",
	reg: "\u00ae",
	deg: "\u00b0"
};

function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		if (body[0] === "#") {
			const code =
				body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
			try {
				return String.fromCodePoint(code);
			} catch {
				return whole;
			}
		}
		return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
	});
}

export function htmlToText(html: string): string {
	const text = html
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(td|th)\s*>/gi, " | ")
		.replace(
			/<\/(p|div|tr|li|ul|ol|table|h[1-6]|section|article|header|footer|blockquote)\s*>/gi,
			"\n"
		)
		.replace(/<[^>]*>/g, "");
	return decodeEntities(text)
		.split("\n")
		.map((line) =>
			line
				.replace(/[ \t\u00a0]+/g, " ")
				.replace(/^ | $/g, "")
				.replace(/ \|$/, "")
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

	return {
		gmailId: message.id,
		from: header(root, "From"),
		subject: header(root, "Subject"),
		receivedAt,
		bodyText,
		attachments
	};
}
