import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbInstance } from "$lib/server/db";
import * as table from "$lib/server/db/schema";
import { checkTotal } from "$lib/orders/totals";
import { saveConnection } from "../gmail";
import { parseMessage } from "../gmailMessage";
import { buildMessages } from "../prompt";
import { firstEmailAt, orderDay } from "../orderDay";
import { readEmail, type ReaderAi } from "../reader";
import { syncOrders, type SyncDeps } from "../sync";
import { createTestDb } from "../testDb";
import {
	loadCases,
	readJson,
	resultPath,
	writeJson,
	type Answer,
	type AnswerOrder,
	type Case,
	type Result
} from "./files";

// Runs the portal over real emails with the AI's answers played back, so it is free and repeatable.
//   ORDER_EMAILS_DIR=<folder> npx vitest --run corpus
// Add UPDATE_ORDER_RESULTS=1 to store what the portal now makes of them; check them again after.

const root = process.env.ORDER_EMAILS_DIR ?? "";
const cases = root ? loadCases(root) : new Map<string, Case[]>();

const answerOf = (c: Case): Answer => {
	const answer = readJson<Answer>(c.answerPath);
	if (!answer) throw new Error(`No answer for ${c.vendor}/${c.name}`);
	return answer;
};
const playBack = (orders: AnswerOrder[]): ReaderAi["run"] =>
	(async () => ({ response: { orders } })) as ReaderAi["run"];

/** The same text on one line: names may be wrapped, and emails mix kinds of spaces and dashes. */
const flat = (s: string) =>
	s
		.normalize("NFKC")
		.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
		.replace(/\s+/g, " ")
		.toLowerCase();

const KEY = Buffer.alloc(32, 7).toString("base64");
const json = (body: unknown) => new Response(JSON.stringify(body));

/** One vendor's emails arriving one at a time, through the same code as the live check. */
async function receive(list: Case[]): Promise<Result> {
	const db: DbInstance = createTestDb();
	const env = {
		GOOGLE_CLIENT_ID: "id",
		GOOGLE_CLIENT_SECRET: "secret",
		ORDERS_TOKEN_KEY: KEY
	};
	await saveConnection(db, { refreshToken: "refresh", email: "team@example.org" }, KEY);
	const files = new Map<string, Uint8Array>();
	let arrived: Case[] = [];
	let current: Answer;
	const fakeFetch = (async (input: RequestInfo | URL) => {
		const path = new URL(String(input)).pathname;
		if (path === "/token") return json({ access_token: "access" });
		if (path.endsWith("/labels")) return json({ labels: [{ id: "L1", name: "orders" }] });
		if (path.endsWith("/messages")) {
			return json({ messages: arrived.map((_, i) => ({ id: `m${i}` })).reverse() });
		}
		const i = Number(path.split("/m").at(-1));
		return json({ ...arrived[i].message, id: `m${i}` });
	}) as typeof fetch;
	const deps = {
		db,
		fetch: fakeFetch,
		env: {
			...env,
			AI: {
				run: ((model: string, request: unknown) =>
					playBack(current.orders)(model, request as never)) as ReaderAi["run"],
				toMarkdown: async ({ name }: { name: string }) => ({
					format: "markdown",
					data: current.attachments[name]
				})
			},
			FORMS_BUCKET: {
				put: async (key: string, bytes: Uint8Array) => void files.set(key, bytes),
				get: async (key: string) => ({ arrayBuffer: async () => files.get(key)!.slice().buffer })
			}
		}
	} as unknown as SyncDeps;

	for (const [i, c] of list.entries()) {
		arrived = list.slice(0, i + 1);
		current = answerOf(c);
		const now = new Date(Number(c.message.internalDate) + 60_000);
		await syncOrders({ ...deps, now: () => now });
	}

	const emails = await db.select().from(table.orderEmails).orderBy(asc(table.orderEmails.gmailId));
	const orders = await db
		.select({ order: table.orders, vendor: table.orderVendors.name, firstEmail: firstEmailAt })
		.from(table.orders)
		.innerJoin(table.orderVendors, eq(table.orders.vendorId, table.orderVendors.id))
		.orderBy(asc(table.orders.orderNumber));
	const items = await db.select().from(table.orderItems).orderBy(asc(table.orderItems.position));
	const parcels = await db
		.select()
		.from(table.orderParcels)
		.orderBy(asc(table.orderParcels.trackingNumber));
	return {
		checked: false,
		emails: emails.map((e) => ({
			email: list[Number(e.gmailId.slice(1))].name,
			status: e.status,
			result: e.result,
			reason: e.reason
		})),
		orders: orders.map(({ order: o, vendor, firstEmail }) => ({
			vendor,
			orderNumber: o.orderNumber,
			orderDate: orderDay(o.orderDate, firstEmail),
			status: o.status,
			items: items
				.filter((x) => x.orderId === o.id)
				.map(({ name, sku, qty, unitCents }) => ({ name, sku, qty, unitCents })),
			shippingCents: o.shippingCents,
			taxCents: o.taxCents,
			discountCents: o.discountCents,
			totalCents: o.totalCents,
			parcels: parcels
				.filter((p) => p.orderId === o.id)
				.map((p) => ({ carrier: p.carrier, trackingNumber: p.trackingNumber }))
		}))
	};
}

describe.skipIf(!root)("real order emails", () => {
	for (const [vendor, list] of cases) {
		describe(vendor, () => {
			it.each(list.map((c) => [c.name, c] as const))("%s", async (_, c) => {
				const answer = answerOf(c);
				const email = parseMessage(c.message);
				const input = {
					subject: email.subject,
					from: email.from,
					body: email.bodyText,
					attachments: email.attachments.map((a) => ({
						filename: a.filename,
						text: answer.attachments[a.filename] ?? ""
					})),
					instructions: ""
				};

				// Everything in the answer must be in the text the AI is sent.
				const sent = flat(buildMessages(input)[1].content);
				const values = answer.orders.flatMap((o) => [
					o.order_number,
					o.po_number ?? "",
					o.order_date,
					o.shipping,
					o.tax,
					...o.discount.split(";"),
					o.total,
					...o.items.flatMap((i) => [i.sku, i.quantity, i.unit_price, i.line_total]),
					...o.parcels.map((p) => p.tracking_number)
				]);
				expect(values.filter((v) => v && !sent.includes(flat(v)))).toEqual([]);

				// And the portal must understand each of them.
				const read = await readEmail({ run: playBack(answer.orders) }, input);
				if (!read.ok) throw new Error(read.message);
				const readings = read.readings.filter((r) => r.type !== "none");
				expect(readings).toHaveLength(answer.orders.length);
				const lost = readings.flatMap((r, n) => {
					const o = answer.orders[n];
					return [
						o.order_date && r.orderDate === null ? `date ${o.order_date}` : "",
						o.shipping && r.shippingCents === null ? `shipping ${o.shipping}` : "",
						o.tax && r.taxCents === null ? `tax ${o.tax}` : "",
						o.discount && r.discountCents === null ? `discount ${o.discount}` : "",
						o.total && r.totalCents === null ? `total ${o.total}` : "",
						...o.items.flatMap((i, k) => [
							i.quantity && r.items[k]?.qty === null ? `quantity ${i.quantity}` : "",
							(i.unit_price || i.line_total) && r.items[k]?.unitCents === null
								? `price ${i.unit_price || i.line_total}`
								: ""
						])
					].filter(Boolean);
				});
				expect(lost).toEqual([]);
				// An email with a known doubt may be one that does not add up.
				for (const [n, r] of answer.doubts.length ? [] : readings.entries()) {
					const priced = r.items.length > 0 && r.items.every((i) => i.unitCents !== null);
					if (r.type !== "order" || r.totalCents === null || !priced) continue;
					expect(checkTotal(r), `order ${n + 1} adds up`).toMatchObject({ sum: r.totalCents });
				}
			});

			it("all together", async () => {
				const result = await receive(list);
				const path = resultPath(root, vendor);
				const stored = readJson<Result>(path);
				if (process.env.UPDATE_ORDER_RESULTS) {
					const same =
						JSON.stringify([stored?.emails, stored?.orders]) ===
						JSON.stringify([result.emails, result.orders]);
					writeJson(path, { ...result, checked: !!stored?.checked && same });
				}
				const { emails, orders } = readJson<Result>(path) ?? {};
				expect([result.emails, result.orders]).toEqual([emails, orders]);
			});
		});
	}
});

describe.skipIf(root)("real order emails", () => {
	it.skip("needs ORDER_EMAILS_DIR", () => {});
});
