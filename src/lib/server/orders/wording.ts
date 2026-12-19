import { compactKey, listed } from "$lib/orders/text";

export const NOTHING_NEW = "Nothing new";
export const KEPT = "Kept the order as it was";

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export const hasNumber = (number: string | null) => compactKey(number ?? "") !== "";
/** "#S-1016" is kept as "S-1016"; null when there is no number in it. */
export const cleanNumber = (number: string) =>
	hasNumber(number) ? number.trim().replace(/^#\s*/, "") : null;
export const orderName = (number: string | null, vendor: string) =>
	number ? `Order ${number}` : `${vendor} order`;

/** What one email did to one order. */
export type Deeds = {
	/** Set when the order is new: its item count, and its total as shown. */
	created: { items: number; total: string } | null;
	/** What was added, such as "the receipt total" or "2 items". */
	added: string[];
	updated: boolean;
	/** Anything else, worded for the history and for the email list. */
	other: { did: string; result: string }[];
};

export const didList = ({ created, added, updated, other }: Deeds): string[] => {
	const did = [
		...(created
			? [`Created the order${created.items ? ` with ${plural(created.items, "item")}` : ""}`]
			: []),
		...added.map((what) => `Added ${what}`),
		...(updated ? ["Updated the order"] : []),
		...other.map((o) => o.did)
	];
	return did.length ? did : [NOTHING_NEW];
};

export const resultLine = (
	{ created, added, updated, other }: Deeds,
	number: string | null,
	vendor: string
): string => {
	const summary = [
		...(created?.items ? [plural(created.items, "item"), created.total] : []),
		...(added.length ? [`added ${listed(added.map((a) => a.replace(/^the /, "")))}`] : []),
		...(updated ? ["updated from this email"] : []),
		...other.map((o) => o.result)
	];
	const name = orderName(number, vendor);
	const title = created ? `New ${number ? lowerFirst(name) : name}` : name;
	if (summary.length) return `${title}: ${summary.join(", ")}`;
	return created ? title : `${name}: nothing new`;
};

/** The history line of an email on an order: what it did before, then what it did now. */
export const historyLine = (before: string | null, did: string[]): string => {
	const history = before && before !== NOTHING_NEW ? before : "";
	return did
		.filter((d) => !history || (d !== NOTHING_NEW && !history.includes(lowerFirst(d))))
		.reduce((all, d) => (all ? `${all}, ${lowerFirst(d)}` : d), history);
};

/** Whether the last thing an email did was to leave the order alone. */
export const wasKept = (did: string): boolean =>
	did.endsWith(KEPT) || did.endsWith(lowerFirst(KEPT));
