import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { checkTotal } from "$lib/orders/totals";
import { compareReading, type OrderSnapshot } from "$lib/orders/compare";
import { formatCents, localDate, shortDate } from "$lib/orders/format";
import { compactKey, listed, orderKey } from "$lib/orders/text";
import type { Reading } from "$lib/orders/types";
import type { DbInstance } from "$lib/server/db";
import {
	inventoryParts,
	orderEmailAttachments,
	orderEmails,
	orders,
	orderVendors
} from "$lib/server/db/schema";
import { inChunks, runBatch } from "./batch";
import { readEmail, type ReaderAi } from "./reader";
import { vendorNameKey } from "./store";
import { parseSources } from "./vendorMatch";
import { claimIsFree, namedVendor, senderVendor, TO_REVIEW } from "./waiting";

export const MAX_INSTRUCTIONS = 2000;
export const UNKNOWN_VENDOR = "This vendor no longer exists. Reload to see the list.";
export const tooLong = (n: number) =>
	`Instructions can be up to ${MAX_INSTRUCTIONS} characters. These are ${n}.`;
export const SOURCES_MESSAGE = "Enter addresses or domains separated by commas.";
export const QUOTA_MESSAGE = "The AI has reached its usage limit. Try again later.";

/** Thrown by a trial when the AI says its usage limit is reached; the rest are not tried. */
export class QuotaReached extends Error {
	constructor() {
		super(QUOTA_MESSAGE);
	}
}
export const NOT_READ_BEFORE = "Not read before";
export const NEVER_READ = "Couldn’t be read this time";
const TRIAL_EMAILS = 5;
/** Emails without a vendor that a trial looks through for this vendor's. */
const TRIAL_SEARCHED = 200;

export type VendorRow = {
	id: string;
	name: string;
	emailSources: string;
	senderDecides: boolean;
	instructions: string;
	changedBy: string | null;
	changedAt: Date | null;
	/** Emails held for review or unreadable that no person has handled. */
	waiting: number;
	orders: number;
};

type Known = { id: string; nameKey: string; emailSources: string };
type Found = Pick<typeof orderEmails.$inferSelect, "fromAddress" | "bodyText" | "readings">;

/** Whose an email without a stored vendor is: its sender's, else the one that was read. */
const vendorIdOf = (email: Found, vendors: Known[]) =>
	(senderVendor(email, vendors) ?? namedVendor(email.readings, vendors))?.id;

const matchColumns = {
	id: orderEmails.id,
	fromAddress: orderEmails.fromAddress,
	bodyText: orderEmails.bodyText,
	readings: orderEmails.readings
};

/** Emails held for review or unreadable that no person has handled. */
const isWaiting = and(inArray(orderEmails.status, TO_REVIEW), isNull(orderEmails.reviewedBy));
const waitingWithoutVendor = (db: DbInstance) =>
	db
		.select(matchColumns)
		.from(orderEmails)
		.where(and(isNull(orderEmails.vendorId), isWaiting));

/** Picks a vendor's emails, also those not stored under it that its sender or reading gives away. */
export async function emailsOfVendor(db: DbInstance, vendorId: string) {
	const [vendors, unassigned] = await Promise.all([
		db.select().from(orderVendors),
		db.select(matchColumns).from(orderEmails).where(isNull(orderEmails.vendorId))
	]);
	const found = unassigned.filter((e) => vendorIdOf(e, vendors) === vendorId).map((e) => e.id);
	// One JSON parameter: D1 allows only 100 in a query.
	return or(
		eq(orderEmails.vendorId, vendorId),
		sql`${orderEmails.id} in (select value from json_each(${JSON.stringify(found)}))`
	);
}

export async function loadVendors(db: DbInstance): Promise<VendorRow[]> {
	const [vendors, counts, unassigned, ordered] = await Promise.all([
		db
			.select()
			.from(orderVendors)
			.orderBy(asc(sql`lower(${orderVendors.name})`)),
		db
			.select({ vendorId: orderEmails.vendorId, n: sql<number>`count(*)` })
			.from(orderEmails)
			.where(isWaiting)
			.groupBy(orderEmails.vendorId),
		waitingWithoutVendor(db),
		db
			.select({ vendorId: orders.vendorId, n: sql<number>`count(*)` })
			.from(orders)
			.groupBy(orders.vendorId)
	]);
	const orderCounts = new Map(ordered.map((c) => [c.vendorId, Number(c.n)]));
	const waiting = new Map(counts.map((c) => [c.vendorId, Number(c.n)]));
	for (const email of unassigned) {
		const id = vendorIdOf(email, vendors);
		if (id) waiting.set(id, (waiting.get(id) ?? 0) + 1);
	}
	return vendors.map((v) => ({
		id: v.id,
		name: v.name,
		emailSources: v.emailSources,
		senderDecides: v.senderDecides,
		instructions: v.instructions,
		changedBy: v.changedBy,
		changedAt: v.changedAt,
		waiting: waiting.get(v.id) ?? 0,
		orders: orderCounts.get(v.id) ?? 0
	}));
}

/** "Alex Chen, Nov 2", or "" when nobody has changed them. */
export const changedLine = (
	v: Pick<VendorRow, "changedBy" | "changedAt">,
	today: string
): string =>
	v.changedBy
		? v.changedAt
			? `${v.changedBy}, ${shortDate(localDate(v.changedAt), today)}`
			: v.changedBy
		: "";

const ADDRESS = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"'.]+$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z0-9]$/;

export type SaveResult =
	| { ok: true; name: string; emailSources: string; waiting: number }
	| { ok: false; status: number; message: string };

const failed = (status: number, message: string): SaveResult => ({ ok: false, status, message });

export async function saveVendor(
	db: DbInstance,
	input: {
		id: string;
		emailSources: string;
		senderDecides: boolean;
		instructions: string;
		by: string;
	},
	now = new Date()
): Promise<SaveResult> {
	const instructions = input.instructions.trim();
	if (instructions.length > MAX_INSTRUCTIONS) {
		return failed(400, tooLong(instructions.length));
	}
	const sources = [...new Set(parseSources(input.emailSources))];
	if (sources.some((s) => !(s.includes("@") ? ADDRESS : DOMAIN).test(s))) {
		return failed(400, SOURCES_MESSAGE);
	}
	const vendors = await db
		.select({
			id: orderVendors.id,
			name: orderVendors.name,
			nameKey: orderVendors.nameKey,
			emailSources: orderVendors.emailSources
		})
		.from(orderVendors);
	const vendor = vendors.find((v) => v.id === input.id);
	if (!vendor) return failed(404, UNKNOWN_VENDOR);
	for (const source of sources) {
		const other = vendors.find(
			(v) => v.id !== vendor.id && parseSources(v.emailSources).includes(source)
		);
		if (other) return failed(400, `${source} is already used by ${other.name}.`);
	}

	const emailSources = sources.join(", ");
	const saved = await db
		.update(orderVendors)
		.set({
			emailSources,
			senderDecides: input.senderDecides,
			instructions,
			changedBy: input.by,
			changedAt: now
		})
		.where(eq(orderVendors.id, vendor.id))
		.returning({ id: orderVendors.id });
	if (!saved.length) return failed(404, UNKNOWN_VENDOR);

	// Done and reviewed emails stay. One being read right now is not touched.
	const known = vendors.map((v) => (v.id === vendor.id ? { ...v, emailSources } : v));
	const found = (await waitingWithoutVendor(db))
		.filter((email) => vendorIdOf(email, known) === vendor.id)
		.map((email) => email.id);
	let waiting = 0;
	for (const which of [
		eq(orderEmails.vendorId, vendor.id),
		...inChunks(found, 80).map((ids) => inArray(orderEmails.id, ids))
	]) {
		const back = await db
			.update(orderEmails)
			.set({
				status: "New",
				reason: "",
				result: "",
				attempts: 0,
				claimedAt: null,
				version: sql`${orderEmails.version} + 1`
			})
			.where(and(which, isWaiting, claimIsFree(now)))
			.returning({ id: orderEmails.id });
		waiting += back.length;
	}
	return { ok: true, name: vendor.name, emailSources, waiting };
}

/** The notice shown after a save. */
export const savedNotice = (name: string, waiting: number): string =>
	`Saved for ${name}. ` +
	(waiting
		? `New emails and the ${waiting} waiting for review will be read this way.`
		: "New emails will be read this way.");

export type RemoveResult =
	| { ok: true; name: string; moved: number; into: string | null }
	| { ok: false; status: number; message: string };

/**
 * Removes a vendor added by mistake. One with orders is merged into `into`: its orders, emails and
 * senders move there, and stored readings take that name so later emails still find the orders.
 * Its inventory parts move too, except one that `into` already has: that vendor's item wins.
 */
export async function removeVendor(
	db: DbInstance,
	input: { id: string; into: string; by: string },
	now = new Date()
): Promise<RemoveResult> {
	const vendors = await db.select().from(orderVendors);
	const vendor = vendors.find((v) => v.id === input.id);
	if (!vendor) return { ok: false, status: 404, message: UNKNOWN_VENDOR };
	const into = vendors.find((v) => v.id === input.into && v.id !== vendor.id);
	const owned = await db.select().from(orders).where(eq(orders.vendorId, vendor.id));
	if (!into && (input.into || owned.length)) {
		return { ok: false, status: 400, message: "Choose the vendor to move its orders to." };
	}

	const drop = db.delete(orderVendors).where(eq(orderVendors.id, vendor.id));
	if (!into) {
		await runBatch(db, [
			db.update(orderEmails).set({ vendorId: null }).where(eq(orderEmails.vendorId, vendor.id)),
			drop
		]);
		return { ok: true, name: vendor.name, moved: 0, into: null };
	}

	const moved = owned.map((o) => ({ ...o, key: orderKey(into.name, o.orderNumber) }));
	const clashes: string[] = [];
	for (const keys of inChunks(moved.flatMap((o) => o.key ?? []))) {
		const rows = await db.select().from(orders).where(inArray(orders.orderKey, keys));
		clashes.push(...rows.map((o) => o.orderNumber ?? ""));
	}
	if (clashes.length) {
		const which = `${clashes.length === 1 ? "order" : "orders"} ${listed(clashes)}`;
		return {
			ok: false,
			status: 409,
			message: `Both ${vendor.name} and ${into.name} have ${which}. Open its email, change the vendor there, save, then try again.`
		};
	}

	const renamed = (
		await db.select({ id: orderEmails.id, readings: orderEmails.readings }).from(orderEmails)
	).flatMap(({ id, readings }) => {
		const isOld = (r: Reading) => vendorNameKey(r.vendor) === vendor.nameKey;
		if (!readings.some(isOld)) return [];
		return {
			id,
			readings: readings.map((r) => (isOld(r) ? { ...r, vendor: into.name } : r))
		};
	});
	const emailSources = [
		...new Set([...parseSources(into.emailSources), ...parseSources(vendor.emailSources)])
	].join(", ");

	const taken = db
		.select({ key: inventoryParts.partKey })
		.from(inventoryParts)
		.where(eq(inventoryParts.vendorId, into.id));
	await runBatch(db, [
		...moved.map((o) =>
			db
				.update(orders)
				.set({ vendorId: into.id, orderKey: o.key, version: o.version + 1, updatedAt: now })
				.where(eq(orders.id, o.id))
		),
		// The new version makes a review form opened before this ask to be reloaded.
		...renamed.map((e) =>
			db
				.update(orderEmails)
				.set({ readings: e.readings, version: sql`${orderEmails.version} + 1` })
				.where(eq(orderEmails.id, e.id))
		),
		db.update(orderEmails).set({ vendorId: into.id }).where(eq(orderEmails.vendorId, vendor.id)),
		db
			.update(orderVendors)
			.set({ emailSources, changedBy: input.by, changedAt: now })
			.where(eq(orderVendors.id, into.id)),
		db
			.update(inventoryParts)
			.set({ vendorId: into.id })
			.where(
				and(eq(inventoryParts.vendorId, vendor.id), notInArray(inventoryParts.partKey, taken))
			),
		drop
	]);
	return { ok: true, name: vendor.name, moved: moved.length, into: into.name };
}

/** The notice shown after a removal. */
export const removedNotice = (name: string, moved: number, into: string | null): string =>
	into && moved
		? `Removed ${name} and moved ${moved} ${moved === 1 ? "order" : "orders"} to ${into}.`
		: `Removed ${name}.`;

export type TrialResult = {
	emailId: string;
	subject: string;
	day: string;
	state: "changed" | "same" | "failed";
	changes: { field: string; before: string; after: string }[];
};

export type TrialDeps = {
	db: DbInstance;
	env: { AI: Pick<ReaderAi, "run">; ORDERS_AI_MODEL?: string };
	now?: () => Date;
};

const totalCheck = (r: Reading): string => {
	const { sum, total, matches } = checkTotal(r);
	if (total === null) return "No total to check";
	return matches
		? `Adds up to ${formatCents(sum)}`
		: `Off by ${formatCents(Math.abs(sum - total))}`;
};

const snapshot = (r: Reading): OrderSnapshot => ({
	orderNumber: r.orderNumber,
	orderDate: r.orderDate,
	shippingCents: r.shippingCents,
	taxCents: r.taxCents,
	discountCents: r.discountCents,
	totalCents: r.totalCents,
	items: r.items.map((i) => ({ name: i.name, sku: i.sku, qty: i.qty, unitCents: i.unitCents }))
});

/** For an email with nothing stored to compare with: what this trial found. */
const firstReading = (after: Reading[]): TrialResult["changes"] => {
	const found = after.filter((r) => r.type !== "none");
	if (!found.length) return [{ field: "Email", before: NOT_READ_BEFORE, after: "Not an order" }];
	return found.map((r) => ({
		field: r.orderNumber ? `Order ${r.orderNumber}` : "Order",
		before: NOT_READ_BEFORE,
		after:
			r.type === "shipping"
				? "Shipping update"
				: `${r.items.length} ${r.items.length === 1 ? "item" : "items"}` +
					(r.totalCents === null ? "" : `, ${formatCents(r.totalCents)}`)
	}));
};

/** Pairs each new reading with the stored one for the same order number, else the same position. */
const compareReadings = (before: Reading[], after: Reading[]) => {
	const changes: TrialResult["changes"] = [];
	const used = new Set<number>();
	const many = after.filter((r) => r.type !== "none").length > 1;
	after.forEach((next, i) => {
		if (next.type === "none") return;
		let at = before.findIndex(
			(b, j) =>
				!used.has(j) &&
				// Read before purchase orders were told apart, it can have that as its number.
				[next.orderNumber, next.poNumber ?? ""].some(
					(n) => n && compactKey(b.orderNumber) === compactKey(n)
				)
		);
		if (at < 0 && before[i] && !used.has(i) && !before[i].orderNumber) at = i;
		if (at < 0 || before[at].type === "none") return;
		used.add(at);
		const old = before[at];
		const prefix = many && next.orderNumber ? `${next.orderNumber}: ` : "";
		for (const c of compareReading(snapshot(old), next)) {
			changes.push({ field: prefix + c.field, before: c.now, after: c.next });
		}
		if (next.type === "order" && old.type === "order") {
			const [was, now] = [totalCheck(old), totalCheck(next)];
			if (was !== now) changes.push({ field: `${prefix}Total check`, before: was, after: now });
		}
	});
	return changes;
};

/** Reads the vendor's 5 newest emails with the given instructions and compares. Stores nothing. */
export async function tryInstructions(
	deps: TrialDeps,
	input: { id: string; instructions: string }
): Promise<TrialResult[]> {
	const { db, env } = deps;
	const today = localDate(deps.now?.() ?? new Date());
	const hasText = sql`(${orderEmails.bodyText} <> '' or exists (select 1 from ${orderEmailAttachments} where ${orderEmailAttachments.emailId} = ${orderEmails.id} and ${orderEmailAttachments.contentType} = 'application/pdf' and coalesce(${orderEmailAttachments.text}, '') <> ''))`;
	const unassigned = await db
		.select(matchColumns)
		.from(orderEmails)
		.where(and(isNull(orderEmails.vendorId), hasText))
		.orderBy(desc(orderEmails.receivedAt))
		.limit(TRIAL_SEARCHED);
	const vendors = await db.select().from(orderVendors);
	const found = unassigned
		.filter((email) => vendorIdOf(email, vendors) === input.id)
		.slice(0, TRIAL_EMAILS)
		.map((email) => email.id);
	const emails = await db
		.select()
		.from(orderEmails)
		.where(and(or(eq(orderEmails.vendorId, input.id), inArray(orderEmails.id, found)), hasText))
		.orderBy(desc(orderEmails.receivedAt))
		.limit(TRIAL_EMAILS);
	if (!emails.length) return [];

	const texts = new Map<string, { filename: string; text: string }[]>();
	for (const ids of inChunks(emails.map((e) => e.id))) {
		const rows = await db
			.select()
			.from(orderEmailAttachments)
			.where(
				and(
					inArray(orderEmailAttachments.emailId, ids),
					eq(orderEmailAttachments.contentType, "application/pdf")
				)
			);
		for (const a of rows) {
			if (!a.text) continue;
			texts.set(a.emailId, [
				...(texts.get(a.emailId) ?? []),
				{ filename: a.filename, text: a.text }
			]);
		}
	}

	const results: TrialResult[] = [];
	for (const email of emails) {
		const base = {
			emailId: email.id,
			subject: email.subject,
			day: shortDate(localDate(email.receivedAt), today)
		};
		let answer: Awaited<ReturnType<typeof readEmail>>;
		try {
			answer = await readEmail(
				env.AI,
				{
					subject: email.subject,
					from: email.fromAddress,
					body: email.bodyText,
					attachments: texts.get(email.id) ?? [],
					instructions: input.instructions
				},
				{ model: env.ORDERS_AI_MODEL }
			);
		} catch {
			answer = { ok: false, kind: "temporary", message: "" };
		}
		if (!answer.ok && answer.kind === "quota") throw new QuotaReached();
		if (!answer.ok) {
			results.push({ ...base, state: "failed", changes: [] });
			continue;
		}
		const neverRead = !email.readings.length || email.status === "Couldn’t read";
		const changes = neverRead
			? firstReading(answer.readings)
			: compareReadings(email.readings, answer.readings);
		results.push({ ...base, state: changes.length ? "changed" : "same", changes });
	}
	return results;
}
