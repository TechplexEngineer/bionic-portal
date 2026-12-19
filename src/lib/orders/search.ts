import { normalizeText, wordSimilarity } from "./text";

export type Purchase = {
	orderId: string;
	date: string | null;
	qty: number;
	unitCents: number | null;
};
/** `purchases` is newest first. */
export type Part = {
	key: string;
	name: string;
	sku: string;
	vendor: string;
	purchases: Purchase[];
};

const words = (s: string) => normalizeText(s).split(" ").filter(Boolean);

/** Parts that look like the query: best match first, then the most recently bought. */
export const searchParts = (query: string, parts: Part[]): { part: Part; score: number }[] => {
	const toks = words(query);
	if (!toks.length) return [];
	const out: { part: Part; score: number }[] = [];
	for (const part of parts) {
		const hay = words(`${part.name} ${part.sku} ${part.vendor}`);
		if (!hay.length) continue;
		const score =
			toks.reduce((s, t) => s + Math.max(...hay.map((w) => wordSimilarity(t, w))), 0) / toks.length;
		if (score >= 0.5) out.push({ part, score });
	}
	const newest = (p: Part) => p.purchases[0]?.date ?? "";
	return out.sort(
		(a, b) =>
			b.score - a.score ||
			(newest(b.part) < newest(a.part) ? -1 : newest(b.part) > newest(a.part) ? 1 : 0)
	);
};

/** The name cut into pieces, marking the words that match the query. Joined, the pieces are the name. */
export const highlight = (name: string, query: string): { text: string; hit: boolean }[] => {
	const toks = words(query);
	return name
		.split(/([\s,]+)/)
		.filter((t) => t !== "")
		.map((text) => {
			const ws = words(text);
			return {
				text,
				hit: ws.length > 0 && toks.some((k) => ws.some((w) => wordSimilarity(k, w) >= 0.6))
			};
		});
};
