import type { GmailMessage, GmailPart } from "../gmailMessage.ts";

// Test support only: turns a saved .eml file into the shape the Gmail API returns for it.
// Plain Node can run this file too (scripts/review-order-emails.mjs), so it has no "$lib" imports.

type Headers = { name: string; value: string }[];

const decode = (bytes: Uint8Array, charset: string): string => {
	try {
		return new TextDecoder(charset || "utf-8").decode(bytes);
	} catch {
		return new TextDecoder().decode(bytes);
	}
};

const unquote = (s: string): Buffer =>
	Buffer.from(
		s
			.replace(/[ \t]+$/gm, "")
			.replace(/=\r?\n/g, "")
			.replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
		"latin1"
	);

/** "=?utf-8?Q?...?=" words, in any charset. Neighbouring words are joined before decoding. */
const decodeWords = (value: string): string =>
	value.replace(/=\?[^?\s]+\?[bq]\?[^?]*\?=(?:\s*=\?[^?\s]+\?[bq]\?[^?]*\?=)*/gi, (run) => {
		const parts: { charset: string; bytes: Buffer }[] = [];
		for (const [, charset, kind, text] of run.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
			const bytes =
				kind.toLowerCase() === "b"
					? Buffer.from(text, "base64")
					: unquote(text.replace(/_/g, "=20"));
			const last = parts.at(-1);
			if (last?.charset === charset) last.bytes = Buffer.concat([last.bytes, bytes]);
			else parts.push({ charset, bytes });
		}
		return parts.map((p) => decode(p.bytes, p.charset.split("*")[0])).join("");
	});

/** One parameter of a header value, including the split and percent-encoded forms of RFC 2231. */
const parameter = (value: string, name: string): string => {
	const found: { order: number; encoded: boolean; text: string }[] = [];
	const pattern = new RegExp(
		`;\\s*${name}(?:\\*(\\d+))?(\\*)?\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]*))`,
		"gi"
	);
	for (const [, order, encoded, quoted, plain] of value.matchAll(pattern)) {
		const text = quoted?.replace(/\\(.)/g, "$1") ?? plain ?? "";
		found.push({ order: Number(order ?? 0), encoded: !!encoded, text });
	}
	found.sort((a, b) => a.order - b.order);
	if (!found.some((f) => f.encoded)) return decodeWords(found.map((f) => f.text).join(""));
	const [, charset = "", rest = ""] = found[0].text.match(/^([^']*)'[^']*'(.*)$/s) ?? [];
	const raw = [rest || found[0].text, ...found.slice(1).map((f) => f.text)].join("");
	const bytes = raw.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
	return decode(Buffer.from(bytes, "latin1"), charset);
};

const split = (raw: string): [string, string] => {
	const gap = raw.match(/\r?\n\r?\n/);
	return gap ? [raw.slice(0, gap.index), raw.slice(gap.index! + gap[0].length)] : [raw, ""];
};

/** `raw` has one character for each byte. */
const toPart = (raw: string): GmailPart => {
	const [head, body] = split(raw.replace(/^\r?\n/, ""));
	const headers: Headers = head
		.replace(/\r?\n(?=[ \t])/g, "")
		.split(/\r?\n/)
		.map((line) => line.match(/^([^:\s]+):\s*(.*)$/))
		.filter((m) => m !== null)
		.map(([, name, value]) => ({
			name,
			value: decodeWords(Buffer.from(value, "latin1").toString("utf8"))
		}));
	const rawHeader = (name: string) =>
		headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
	const type = rawHeader("content-type");
	const mimeType = type.split(";")[0].trim().toLowerCase() || "text/plain";
	const filename =
		parameter(rawHeader("content-disposition"), "filename") || parameter(type, "name");

	const boundary = parameter(type, "boundary");
	if (mimeType.startsWith("multipart/") && boundary) {
		const line = `--${boundary}`;
		const sections = `\n${body}`.split(`\n${line}`).slice(1);
		const end = sections.findIndex((s) => s.startsWith("--"));
		const parts = (end < 0 ? sections : sections.slice(0, end)).map((s) =>
			toPart(s.replace(/^[ \t]*\r?\n/, "").replace(/\r$/, ""))
		);
		return { mimeType, filename, headers, parts };
	}

	const encoding = rawHeader("content-transfer-encoding").trim().toLowerCase();
	let bytes: Uint8Array =
		encoding === "base64"
			? Buffer.from(body, "base64")
			: encoding === "quoted-printable"
				? unquote(body)
				: Buffer.from(body, "latin1");
	// Gmail gives text as UTF-8, whatever the email used.
	if (mimeType.startsWith("text/")) {
		bytes = Buffer.from(decode(bytes, parameter(type, "charset")), "utf8");
	}
	const data = Buffer.from(bytes).toString("base64url");
	return { mimeType, filename, headers, body: { size: bytes.length, data } };
};

export const emlToGmail = (bytes: Uint8Array, id: string): GmailMessage => {
	const payload = toPart(Buffer.from(bytes).toString("latin1"));
	const date = payload.headers?.find((h) => h.name.toLowerCase() === "date")?.value ?? "";
	return { id, internalDate: String(new Date(date).getTime()), payload };
};
