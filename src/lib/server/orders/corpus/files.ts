import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GmailMessage } from "../gmailMessage.ts";
import { emlToGmail } from "./eml.ts";

// Real order emails and their checked answers. They hold home addresses and card endings, so they
// live in a private folder named by ORDER_EMAILS_DIR and must never be added to this repository.
//   emails/<Vendor>/<email>.eml
//   answers/<Vendor>/<email>.json   an Answer
//   answers/<Vendor>/_orders.json   a Result
// Plain Node runs this file too, so it has no "$lib" imports.

/** What the AI should answer for one email, with every value as printed. */
export type AnswerOrder = {
	kind: "order" | "shipping";
	vendor: string;
	order_number: string;
	po_number?: string;
	order_date: string;
	items: {
		name: string;
		sku: string;
		quantity: string;
		unit_price: string;
		line_total: string;
		unclear: string;
	}[];
	shipping: string;
	tax: string;
	discount: string;
	total: string;
	parcels: { carrier: string; tracking_number: string }[];
	delivered: boolean;
};
export type Answer = {
	/** True once a person has compared it with the email. */
	checked: boolean;
	/** What to look at first. */
	doubts: string[];
	/** The text of each PDF, by file name, as the AI gets it. */
	attachments: Record<string, string>;
	orders: AnswerOrder[];
};
/** What the portal holds after reading all of a vendor's emails in order. */
export type Result = {
	checked: boolean;
	/** An answer changed after this was stored. */
	stale?: boolean;
	emails: unknown[];
	orders: unknown[];
};

export type Case = { vendor: string; name: string; message: GmailMessage; answerPath: string };

const folders = (dir: string) =>
	readdirSync(dir, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort();

/** Every email by vendor, oldest first. */
export const loadCases = (root: string): Map<string, Case[]> =>
	new Map(
		folders(join(root, "emails")).map((vendor) => [
			vendor,
			readdirSync(join(root, "emails", vendor))
				.filter((file) => file.endsWith(".eml"))
				.map((file) => {
					const name = file.slice(0, -".eml".length);
					const bytes = readFileSync(join(root, "emails", vendor, file));
					return {
						vendor,
						name,
						message: emlToGmail(bytes, `${vendor}/${name}`),
						answerPath: join(root, "answers", vendor, `${name}.json`)
					};
				})
				.sort(
					(a, b) =>
						Number(a.message.internalDate) - Number(b.message.internalDate) ||
						a.name.localeCompare(b.name)
				)
		])
	);

export const resultPath = (root: string, vendor: string) =>
	join(root, "answers", vendor, "_orders.json");
export const readJson = <T>(path: string): T | null =>
	existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
export const writeJson = (path: string, value: unknown) =>
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
