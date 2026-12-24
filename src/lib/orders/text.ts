// Text rules shared by the browser and the server. Import nothing server-only here.

/** Lowercase search text: "20 DP" becomes "20dp", "20-tooth" becomes "20t", punctuation is dropped. */
export const normalizeText = (s: string): string =>
	s
		.toLowerCase()
		.replace(/(\d)\s*-?\s*(tooth|teeth)\b/g, "$1t")
		.replace(/(\d)\s+(dp|t|mm|awg)\b/g, "$1$2")
		.replace(/[^a-z0-9./]+/g, " ")
		.trim();

const edits = (a: string, b: string): number => {
	const m: number[][] = [];
	for (let i = 0; i <= a.length; i++) {
		m[i] = [i];
		for (let j = 1; j <= b.length; j++) {
			if (!i) {
				m[0][j] = j;
				continue;
			}
			m[i][j] = Math.min(
				m[i - 1][j] + 1,
				m[i][j - 1] + 1,
				m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				m[i][j] = Math.min(m[i][j], m[i - 2][j - 2] + 1);
			}
		}
	}
	return m[a.length][b.length];
};

/** How well one normalized query word matches one normalized word, 0 to 1. */
export const wordSimilarity = (query: string, word: string): number => {
	if (!query || !word) return 0;
	if (query === word || query + "s" === word || word + "s" === query) return 1;
	if (word.startsWith(query)) return 0.88;
	if (query.length > 2 && word.includes(query)) return 0.75;
	if (/\d/.test(query + word) || query.length < 3) return 0;
	const s = 1 - edits(query, word) / Math.max(query.length, word.length);
	return s >= 0.6 ? s * 0.9 : 0;
};

/** Average best match of each word of `text` against the words of `hay`, 0 to 1. */
export const scoreText = (text: string, hay: string): number => {
	const toks = normalizeText(text).split(" ").filter(Boolean);
	const words = normalizeText(hay).split(" ");
	if (!toks.length) return 0;
	return (
		toks.reduce((n, t) => n + Math.max(...words.map((w) => wordSimilarity(t, w))), 0) / toks.length
	);
};

export const compactKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** One part: its part number, or its name when it has none. */
export const itemKey = (item: { sku: string; name: string }): string =>
	compactKey(item.sku) || compactKey(item.name) || item.name.trim().toLowerCase();

const COMPANY_ENDINGS = new Set(["inc", "llc", "ltd", "co", "corp", "company"]);

/** Vendor name for comparing: "AndyMark, Inc." and "andymark" are the same vendor. */
export const vendorKey = (s: string): string => {
	const words = s
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
	if (words.length > 1 && COMPANY_ENDINGS.has(words[words.length - 1])) words.pop();
	return words.join("");
};

/** Words that say what kind of business a vendor is, not which one. */
const GENERIC_WORDS = new Set([
	...COMPANY_ENDINGS,
	...["com", "net", "org", "io", "store", "shop", "online", "supply", "usa", "us"],
	...["robotics", "products", "electronics", "industries"]
]);

/** The same vendor written shorter or longer: "Amazon.com" and "Amazon", "REV" and "REV Robotics". */
export const isSameVendor = (a: string, b: string): boolean => {
	const words = (s: string) =>
		(s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w !== "the");
	const adds = (long: string[], short: string[]) =>
		long.some(
			(_, n) =>
				long.slice(0, n + 1).join("") === short.join("") &&
				long.slice(n + 1).every((w) => GENERIC_WORDS.has(w))
		);
	return vendorKey(a) === vendorKey(b) || adds(words(a), words(b)) || adds(words(b), words(a));
};

/** One order is one vendor plus one order number, ignoring case and punctuation. */
export const orderKey = (vendor: string, number: string | null): string | null => {
	const n = compactKey(number ?? "");
	return n ? `${vendorKey(vendor)}/${n}` : null;
};

/** "a", "a and b", "a, b and c". */
export const listed = (parts: string[]): string =>
	parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/**
 * How many pieces a product name says are in one pack: "20-Pack", "(2PCS)", "Pack of 1,000". Compared
 * with a quantity, which must count packs.
 */
export const packSizes = (name: string): number[] =>
	[
		...name.matchAll(/\b(\d[\d,]*)\s*[-/]?\s*(?:packs?|pk|pcs?|pieces?|count|ct)\b/gi),
		...name.matchAll(/\b(?:packs?|packages?|sets?|bags?|box(?:es)?)\s+of\s+(\d[\d,]*)/gi)
	]
		.map((m) => Number(m[1].replace(/,/g, "")))
		.filter((n) => n > 1);

/**
 * The count some shops print before a name: "2 x Cable chain" is two of "Cable chain". A digit after
 * the x makes it a size, like "2 x 4 lumber".
 */
export const leadingCount = (name: string): { qty: number; name: string } | null => {
	const m = name.trim().match(/^([1-9]\d{0,2})\s*[x×]\s+([a-z].*)$/is);
	return m && { qty: Number(m[1]), name: m[2] };
};

const isMcMaster = (text: string) => /mcmaster/i.test(text);

/** McMaster-Carr adds a shipment to its number on packing lists: 7146841-01 is order 7146841. */
export const withoutShipment = (vendor: string, number: string): string =>
	isMcMaster(vendor) ? number.trim().replace(/^(\d{5,})-\d{1,2}$/, "$1") : number;

/** The Thrifty Bot prints every order number with TTB before it, which the AI may leave out. */
const withPrefix = (vendor: string, number: string): string =>
	/thrifty\s*bot/i.test(vendor) && /^\d{4,7}$/.test(number) ? `TTB${number}` : number;

/**
 * The order's own number and the purchase order, as read. McMaster-Carr's own numbers have no letters,
 * so anything else is the purchase order, which a customer uses again and must not name the order.
 */
export const vendorNumbers = (
	vendor: string,
	orderNumber: string,
	poNumber: string
): { orderNumber: string; poNumber: string | null } =>
	isMcMaster(vendor) && /[a-z]/i.test(orderNumber)
		? { orderNumber: "", poNumber: poNumber || orderNumber }
		: {
				orderNumber: withPrefix(vendor, withoutShipment(vendor, orderNumber)),
				poNumber: poNumber || null
			};
