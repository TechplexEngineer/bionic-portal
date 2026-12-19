import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orderParcels, orders, partRequests } from "$lib/server/db/schema";
import { localDate, shortDate, today as newYorkToday } from "$lib/orders/format";
import { readLink, WCP } from "$lib/orders/links";
import {
	lineKeys,
	matchRequests,
	type OrderInput,
	type RequestInput,
	type RequestMatch
} from "$lib/orders/requests";
import { orderNote, parcelNote, shownStatus } from "$lib/orders/status";
import type { OrderStatus } from "$lib/orders/types";
import { firstEmailAt, orderDay } from "./orderDay";
import { loadRequestOrders } from "./queries";

type Viewer = { id: string; role: string };
type Row = typeof partRequests.$inferSelect;

export type RequestView = {
	id: string;
	item: string;
	qty: number;
	vendor: string;
	part: string;
	url: string;
	notes: string;
	/** Who asked; empty only for a request whose person was deleted and who had no name. */
	by: string;
	/** The New York day it was asked, YYYY-MM-DD. */
	day: string;
	canEdit: boolean;
	/** The link as a safe web address, or null. */
	href: string | null;
	got: number;
	needs: string;
	maybe: {
		lineKey: string;
		name: string;
		sku: string;
		qty: number;
		orderId: string;
		orderNumber: string | null;
		date: string | null;
	} | null;
};

export type OrderedView = {
	id: string;
	item: string;
	qty: number;
	by: string;
	day: string;
	/** An order status, or "Ordered" when an admin marked it. */
	status: string;
	where: string;
	note: string;
	/** What the Undo button answers for: the hand mark or the matched lines. */
	seen: string;
};

const ORDERED_SHOWN = 30;

/** Stands for why a request counts as ordered, so Undo can tell the admin's view is out of date. */
const seenOf = (r: Row, m: RequestMatch | undefined) =>
	r.markedBy !== null ? `hand:${r.markedBy}` : (m?.orders ?? []).map((o) => o.lineKey).join("|");
/** D1 allows 100 bound values in a statement. */
const CHUNK = 90;

const chunks = <T>(list: T[]): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
	return out;
};

const toInput = (r: Row): RequestInput => ({
	id: r.id,
	item: r.item,
	qty: r.qty,
	vendor: r.vendor,
	part: r.part,
	url: r.url,
	requestedOn: localDate(r.createdAt),
	markedBy: r.markedBy,
	confirmedLine: r.confirmedLine,
	rejectedLines: r.rejectedLines
});

/** Every request still on the list, oldest first, and what the orders give each of them. */
async function readState(db: DbInstance) {
	const rows = await db
		.select()
		.from(partRequests)
		.where(isNull(partRequests.removedAt))
		.orderBy(asc(partRequests.createdAt), asc(partRequests.id));
	const unmarked = rows.filter((r) => r.markedBy === null);
	const found: OrderInput[] = unmarked.length
		? await loadRequestOrders(db, localDate(unmarked[0].createdAt))
		: [];
	const matches = matchRequests(rows.map(toInput), found);
	const done = (r: Row) => {
		const m = matches.get(r.id);
		return r.markedBy !== null || (!!m && m.got >= m.want);
	};
	return { rows, orders: found, matches, done };
}

/** Status and shipping note of the orders that filled the finished requests. */
async function orderFacts(db: DbInstance, ids: string[], today: string) {
	const facts = new Map<string, { status: string; note: string }>();
	for (const some of chunks(ids)) {
		const rows = await db
			.select({ order: orders, firstEmail: firstEmailAt })
			.from(orders)
			.where(inArray(orders.id, some));
		const parcels = await db
			.select()
			.from(orderParcels)
			.where(inArray(orderParcels.orderId, some))
			.orderBy(asc(orderParcels.createdAt));
		for (const { order, firstEmail } of rows) {
			const boxes = parcels.filter((p) => p.orderId === order.id);
			const orderDate = orderDay(order.orderDate, firstEmail);
			const stored = { ...order, orderDate, status: order.status as OrderStatus, parcels: boxes };
			const shown = shownStatus(stored, today);
			const shipping = boxes.map((p) => parcelNote(p, today)).join(". ");
			facts.set(order.id, {
				status: shown,
				note: shown === "Placed" ? "" : shipping || orderNote(stored, shown, today)
			});
		}
	}
	return facts;
}

const needs = (r: Row, got: number, want: number) =>
	got
		? `${got} of ${want} ordered`
		: r.vendor === WCP && r.url && !r.part
			? "Needs part number"
			: !r.vendor && !r.url
				? "Needs vendor"
				: "";

export async function loadRequests(
	db: DbInstance,
	user: Viewer,
	today: string = newYorkToday()
): Promise<{ waiting: RequestView[]; ordered: OrderedView[] }> {
	const { rows, orders: found, matches, done } = await readState(db);
	const newestFirst = [...rows].reverse();
	const admin = user.role === "admin";

	const waiting = newestFirst
		.filter((r) => !done(r))
		.map((r): RequestView => {
			const m = matches.get(r.id);
			const line = m?.maybe;
			const order = line && found.find((o) => o.id === line.orderId);
			return {
				id: r.id,
				item: r.item,
				qty: r.qty,
				vendor: r.vendor,
				part: r.part,
				url: r.url,
				notes: r.notes,
				by: r.requestedByName,
				day: localDate(r.createdAt),
				canEdit: admin || (r.requestedBy !== null && r.requestedBy === user.id),
				href: readLink(r.url)?.url ?? null,
				got: m?.got ?? 0,
				needs: needs(r, m?.got ?? 0, m?.want ?? r.qty),
				maybe: line
					? {
							lineKey: line.lineKey,
							name: line.name,
							sku: line.sku,
							qty: line.qty,
							orderId: line.orderId,
							orderNumber: order?.orderNumber ?? null,
							date: order?.date ?? null
						}
					: null
			};
		});

	const finished = newestFirst.filter(done).slice(0, ORDERED_SHOWN);
	const lastOrder = (m: RequestMatch | undefined) => {
		const ids = [...new Set((m?.orders ?? []).map((o) => o.id))];
		return ids.map((id) => found.find((o) => o.id === id)!);
	};
	const facts = await orderFacts(
		db,
		[...new Set(finished.flatMap((r) => lastOrder(matches.get(r.id)).map((o) => o.id)))],
		today
	);
	const ordered = finished.map((r): OrderedView => {
		const base = {
			seen: seenOf(r, matches.get(r.id)),
			id: r.id,
			item: r.item,
			qty: r.qty,
			by: r.requestedByName,
			day: localDate(r.createdAt)
		};
		const used = lastOrder(matches.get(r.id));
		const last = used.at(-1);
		if (!last) {
			return {
				...base,
				status: "Ordered",
				where: `Marked by ${r.markedBy}`,
				note: "No order email"
			};
		}
		const fact = facts.get(last.id);
		const refs = used.map((o) => o.orderNumber).filter((n): n is string => !!n);
		return {
			...base,
			status: fact?.status ?? "Placed",
			where: refs.length
				? `${last.vendor}, ${used.length > 1 ? "orders" : "order"} ${refs.join(" and ")}`
				: last.vendor,
			note:
				(last.date ? `Ordered ${shortDate(last.date, today)}` : "Ordered") +
				(fact?.note ? `. ${fact.note}` : "")
		};
	});
	return { waiting, ordered };
}

// ---- Actions -------------------------------------------------------------------------------

export type Failure = { status: number; message: string };
export type Values = { item: string; qty: string; vendor: string; part: string };
export type EditValues = Values & { url: string; notes: string };
export type Outcome<T = object> = ({ ok: true } & T) | ({ ok: false } & Failure);
export type Errors = Partial<Record<"item" | "qty" | "vendor" | "part" | "url" | "notes", string>>;

const LIMITS = { item: 300, vendor: 100, part: 100, url: 2000, notes: 2000 };
const QTY_MESSAGE = "Enter 1 or more.";

const gone: Failure = {
	status: 409,
	message: "This request changed or is gone. Reload to see it."
};
const notYours: Failure = { status: 403, message: "You can only change your own requests." };
const finished: Failure = {
	status: 409,
	message: "This request has already been ordered, so it can't be changed."
};

const goodQty = (q: string) => /^[1-9]\d{0,3}$/.test(q);

type Fields = {
	item: string;
	qty: number;
	vendor: string;
	part: string;
	url: string;
	notes: string;
};
type Checked = { ok: true; fields: Fields } | { ok: false; errors: Errors };

function checkLengths(values: Partial<Record<keyof typeof LIMITS, string>>, errors: Errors) {
	for (const name of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
		if ((values[name] ?? "").length > LIMITS[name]) {
			errors[name] = `Keep it under ${LIMITS[name]} characters.`;
		}
	}
}

/** The details of a new request. A pasted link is read again here, whatever the form sent. */
export function checkNew(values: Values): Checked {
	const errors: Errors = {};
	const entry = values.item.trim();
	if (!entry) errors.item = "Enter what you need.";
	if (!goodQty(values.qty.trim())) errors.qty = QTY_MESSAGE;
	const link = entry.length <= LIMITS.url ? readLink(entry) : null;
	if (link) {
		if (link.url.length > LIMITS.url) errors.item = "That link is too long.";
		checkLengths({ part: values.part.trim() }, errors);
	} else checkLengths({ ...values, item: entry }, errors);
	if (Object.keys(errors).length) return { ok: false, errors };
	return {
		ok: true,
		fields: {
			item: link ? link.name.slice(0, LIMITS.item) : entry,
			qty: Number(values.qty.trim()),
			vendor: link ? link.vendor : values.vendor.trim(),
			part: !link || link.vendor === WCP ? values.part.trim() : "",
			url: link ? link.url : "",
			notes: ""
		}
	};
}

export function checkEdit(values: EditValues): Checked {
	const errors: Errors = {};
	const trimmed = Object.fromEntries(
		Object.entries(values).map(([k, v]) => [k, v.trim()])
	) as EditValues;
	if (!trimmed.item) errors.item = "Enter what you need.";
	if (!goodQty(trimmed.qty)) errors.qty = QTY_MESSAGE;
	checkLengths(trimmed, errors);
	let url = "";
	if (trimmed.url) {
		const link = trimmed.url.length <= LIMITS.url ? readLink(trimmed.url) : null;
		if (link) url = link.url;
		else errors.url ??= "Enter a web address that starts with http:// or https://.";
	}
	if (Object.keys(errors).length) return { ok: false, errors };
	return {
		ok: true,
		fields: {
			item: trimmed.item,
			qty: Number(trimmed.qty),
			vendor: trimmed.vendor,
			part: trimmed.part,
			url,
			notes: trimmed.notes
		}
	};
}

export async function addRequest(
	db: DbInstance,
	by: { id: string; name: string },
	fields: Fields,
	now: Date = new Date()
): Promise<string> {
	const [row] = await db
		.insert(partRequests)
		.values({ ...fields, requestedBy: by.id, requestedByName: by.name, createdAt: now })
		.returning({ id: partRequests.id });
	return row.id;
}

/** Owners change their own requests; admins change anyone's. The condition goes in the statement. */
const mayChange = (user: Viewer): SQL | undefined =>
	user.role === "admin" ? undefined : eq(partRequests.requestedBy, user.id);

const isOwner = (user: Viewer, r: Row) =>
	user.role === "admin" || (r.requestedBy !== null && r.requestedBy === user.id);

export async function editRequest(
	db: DbInstance,
	user: Viewer,
	id: string,
	fields: Fields
): Promise<Outcome> {
	const state = await readState(db);
	const row = state.rows.find((r) => r.id === id);
	if (!row) return { ok: false, ...gone };
	if (!isOwner(user, row)) return { ok: false, ...notYours };
	if (state.done(row)) return { ok: false, ...finished };
	const changed = await db
		.update(partRequests)
		.set(fields)
		.where(
			and(
				eq(partRequests.id, id),
				isNull(partRequests.removedAt),
				isNull(partRequests.markedBy),
				mayChange(user)
			)
		)
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...gone };
}

export async function removeRequest(
	db: DbInstance,
	user: Viewer,
	id: string,
	now: Date = new Date()
): Promise<Outcome<{ item: string }>> {
	const state = await readState(db);
	const row = state.rows.find((r) => r.id === id);
	if (!row) return { ok: false, ...gone };
	if (!isOwner(user, row)) return { ok: false, ...notYours };
	if (state.done(row)) return { ok: false, ...finished };
	const changed = await db
		.update(partRequests)
		.set({ removedAt: now })
		.where(
			and(
				eq(partRequests.id, id),
				isNull(partRequests.removedAt),
				isNull(partRequests.markedBy),
				mayChange(user)
			)
		)
		.returning({ item: partRequests.item });
	return changed.length ? { ok: true, item: changed[0].item } : { ok: false, ...gone };
}

export async function restoreRequest(db: DbInstance, user: Viewer, id: string): Promise<Outcome> {
	const [row] = await db.select().from(partRequests).where(eq(partRequests.id, id)).limit(1);
	if (!row || !row.removedAt) return { ok: false, ...gone };
	if (!isOwner(user, row)) return { ok: false, ...notYours };
	const changed = await db
		.update(partRequests)
		.set({ removedAt: null })
		.where(and(eq(partRequests.id, id), isNotNull(partRequests.removedAt), mayChange(user)))
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...gone };
}

export async function markOrdered(
	db: DbInstance,
	id: string,
	adminName: string,
	now: Date = new Date()
): Promise<Outcome> {
	const state = await readState(db);
	const row = state.rows.find((r) => r.id === id);
	if (!row) return { ok: false, ...gone };
	if (state.done(row)) return { ok: false, ...finished };
	const changed = await db
		.update(partRequests)
		.set({ markedBy: adminName, markedAt: now })
		.where(
			and(eq(partRequests.id, id), isNull(partRequests.removedAt), isNull(partRequests.markedBy))
		)
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...gone };
}

/** The suggestion an admin answers must still be the one the page showed. */
async function currentSuggestion(db: DbInstance, id: string, lineKey: string) {
	const state = await readState(db);
	const row = state.rows.find((r) => r.id === id);
	const maybe = state.matches.get(id)?.maybe;
	if (!row || row.markedBy !== null || !maybe || maybe.lineKey !== lineKey) return null;
	const order = state.orders.find((o) => o.id === maybe.orderId);
	const keys = (order?.lines ?? [])
		.map((line) => lineKeys(maybe.orderId, line))
		.filter(([key]) => key === lineKey);
	return { row, maybe, vendor: order?.vendor ?? "", keys: [...new Set(keys.flat())] };
}

const changedSuggestion: Failure = {
	status: 409,
	message: "That suggestion has changed. Reload to see it."
};

/** Not rejected under any of the line's keys, also not since it was read. */
const notRejected = (keys: string[]) =>
	and(
		...keys.map(
			(key) =>
				sql`not exists (select 1 from json_each(${partRequests.rejectedLines}) where value = ${key})`
		)
	);

export async function confirmSuggestion(
	db: DbInstance,
	id: string,
	lineKey: string
): Promise<Outcome> {
	const found = await currentSuggestion(db, id, lineKey);
	if (!found) return { ok: false, ...changedSuggestion };
	const changed = await db
		.update(partRequests)
		.set({
			confirmedLine: lineKey,
			part: found.maybe.sku || found.row.part,
			vendor: found.vendor || found.row.vendor
		})
		.where(
			and(
				eq(partRequests.id, id),
				isNull(partRequests.removedAt),
				isNull(partRequests.markedBy),
				// Still the line read above; a confirmed line that vanished may be guessed again.
				found.row.confirmedLine === null
					? isNull(partRequests.confirmedLine)
					: eq(partRequests.confirmedLine, found.row.confirmedLine),
				notRejected(found.keys)
			)
		)
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...changedSuggestion };
}

export async function rejectSuggestion(
	db: DbInstance,
	id: string,
	lineKey: string
): Promise<Outcome> {
	const found = await currentSuggestion(db, id, lineKey);
	if (!found) return { ok: false, ...changedSuggestion };
	const changed = await db
		.update(partRequests)
		.set({ rejectedLines: sql`json_insert(${partRequests.rejectedLines}, '$[#]', ${lineKey})` })
		.where(
			and(
				eq(partRequests.id, id),
				isNull(partRequests.removedAt),
				isNull(partRequests.markedBy),
				notRejected(found.keys)
			)
		)
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...changedSuggestion };
}

/** Takes a request back out of Ordered. The lines that filled it never match it again. */
export async function undoOrdered(db: DbInstance, id: string, seen: string): Promise<Outcome> {
	const state = await readState(db);
	const row = state.rows.find((r) => r.id === id);
	const lines = (state.matches.get(id)?.orders ?? []).map((o) => o.lineKey);
	if (!row || !state.done(row)) {
		return { ok: false, status: 409, message: "This request is not marked ordered any more." };
	}
	if (seenOf(row, state.matches.get(id)) !== seen) {
		return { ok: false, status: 409, message: "This request just changed. Reload to see it." };
	}
	const rejected = [...new Set([...row.rejectedLines, ...lines])];
	const changed = await db
		.update(partRequests)
		.set({ markedBy: null, markedAt: null, confirmedLine: null, rejectedLines: rejected })
		.where(
			and(
				eq(partRequests.id, id),
				isNull(partRequests.removedAt),
				row.markedBy === null
					? isNull(partRequests.markedBy)
					: eq(partRequests.markedBy, row.markedBy),
				sql`${partRequests.rejectedLines} = ${JSON.stringify(row.rejectedLines)}`
			)
		)
		.returning({ id: partRequests.id });
	return changed.length ? { ok: true } : { ok: false, ...gone };
}
