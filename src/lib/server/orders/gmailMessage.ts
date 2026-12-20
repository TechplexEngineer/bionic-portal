import { Parser } from "htmlparser2";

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
	/** Over the limit: it is only named, not fetched. */
	tooLarge?: true;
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

export const MAX_HTML_CHARS = 1_000_000;
// htmlparser2 looks up closing tags in its own element stack, so the input is fed in chunks and
// abandoned once nesting gets absurd; that bounds the work per chunk.
const CHUNK_CHARS = 16_000;
const MAX_DEPTH = 1_000;
const DROPPED = new Set(["head", "title", "style", "script"]);
const BLOCKS = new Set([
	"p",
	"div",
	"li",
	"ul",
	"ol",
	"br",
	"hr",
	"blockquote",
	"section",
	"article",
	"header",
	"footer",
	"pre",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6"
]);

/** Text collected for one place (the page, or one table cell), one finished line at a time. */
type Block = { lines: string[]; current: string };
type Cell = { block: Block; hasTable: boolean };
type TableState = { outer: Block; cell: Cell | null; cells: Cell[] };

const newBlock = (): Block => ({ lines: [], current: "" });

function endLine(block: Block) {
	const line = block.current.replace(/\s+/g, " ").trim();
	block.current = "";
	if (line) block.lines.push(line);
}

/**
 * Plain text from email HTML. htmlparser2 does the tokenizing (no tree); the rules here are ours:
 * block tags break lines, a row with several cells is one "a | b | c" line, a one-cell row (a
 * layout cell) or a cell holding another table keeps its own lines.
 */
export function htmlToText(input: string): string {
	const html = input.length > MAX_HTML_CHARS ? input.slice(0, MAX_HTML_CHARS) : input;
	const root = newBlock();
	const tables: TableState[] = [];
	let dropping = 0;
	let depth = 0;
	let stopped = false;

	const target = (): Block => {
		const table = tables[tables.length - 1];
		return table ? (table.cell?.block ?? table.outer) : root;
	};

	const closeCell = (table: TableState) => {
		if (!table.cell) return;
		endLine(table.cell.block);
		table.cells.push(table.cell);
		table.cell = null;
	};

	const endRow = (table: TableState) => {
		closeCell(table);
		const { cells, outer } = table;
		table.cells = [];
		if (cells.length === 0) return;
		endLine(outer);
		if (cells.length === 1 || cells.some((c) => c.hasTable)) {
			for (const cell of cells) outer.lines.push(...cell.block.lines);
		} else {
			const line = cells.map((c) => c.block.lines.join(" ")).join(" | ");
			outer.lines.push(line);
		}
	};

	const parser = new Parser(
		{
			onopentag(name) {
				if (++depth > MAX_DEPTH) stopped = true;
				if (DROPPED.has(name)) dropping++;
				if (dropping) return;
				const table = tables[tables.length - 1];
				if (name === "table") {
					if (table?.cell) table.cell.hasTable = true;
					endLine(target());
					tables.push({ outer: target(), cell: null, cells: [] });
				} else if (name === "tr") {
					if (table) endRow(table);
				} else if (name === "td" || name === "th") {
					if (table) {
						closeCell(table);
						table.cell = { block: newBlock(), hasTable: false };
					}
				} else if (BLOCKS.has(name)) {
					endLine(target());
				}
			},
			onclosetag(name) {
				depth--;
				if (DROPPED.has(name)) {
					dropping--;
					return;
				}
				if (dropping) return;
				const table = tables[tables.length - 1];
				if (name === "table") {
					if (table) {
						endRow(table);
						tables.pop();
						endLine(target());
					}
				} else if (name === "tr") {
					if (table) endRow(table);
				} else if (name === "td" || name === "th") {
					if (table) closeCell(table);
				} else if (BLOCKS.has(name)) {
					endLine(target());
				}
			},
			ontext(data) {
				if (!dropping) target().current += data.replace(/\s+/g, " ");
			}
		},
		{ decodeEntities: true }
	);

	for (let i = 0; i < html.length && !stopped; i += CHUNK_CHARS) {
		parser.write(html.slice(i, i + CHUNK_CHARS));
	}
	parser.end();
	endLine(root);
	return root.lines.join("\n");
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

/**
 * Whether `full` has a part number, price or other number that `text` does not. Only digits count,
 * so "(800) 555-0100" and "800-555-0100" are the same; web addresses are left out.
 */
const lacksNumbers = (text: string, full: string): boolean => {
	const digits = (s: string) => s.replace(/\D/g, "");
	const withoutLinks = (s: string) => s.replace(/https?:\/\/\S+/g, " ");
	const known = digits(withoutLinks(text));
	const numbers = withoutLinks(full).match(/[\w.,/-]*\d[\w.,/-]*/g) ?? [];
	return numbers.map(digits).some((n) => n.length >= 3 && !known.includes(n));
};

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
			if (contentType && hasContent && !inlineImage) {
				const kept: ParsedAttachment = { filename, contentType, size };
				if (size > MAX_ATTACHMENT_BYTES) kept.tooLarge = true;
				else if (part.body?.attachmentId) kept.attachmentId = part.body.attachmentId;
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
	const htmlText = html.map(htmlToText).join("\n").trim();
	// Some vendors send a plain part that only holds a dot or "view this in HTML".
	const isBlank = !/[\p{L}\p{N}]/u.test(plainText);
	const isStub = plainText.length < 200 && htmlText.length > plainText.length * 4;
	const isPartial = lacksNumbers(plainText, htmlText) && !lacksNumbers(htmlText, plainText);
	const bodyText = isBlank || isStub || isPartial ? htmlText : plainText;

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
