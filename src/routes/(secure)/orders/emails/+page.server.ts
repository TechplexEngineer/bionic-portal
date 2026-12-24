import { error } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { today } from "$lib/orders/format";
import { DONE_STATUSES } from "$lib/orders/review";
import { orderEmails, orderVendors } from "$lib/server/db/schema";
import { requireOrdersUser } from "$lib/server/orders/access";
import { getConnection } from "$lib/server/orders/gmail";
import { loadEmails } from "$lib/server/orders/review";
import type { PageServerLoad } from "./$types";

const OUTCOMES = {
	connected: { ok: true, text: "Gmail is connected." },
	failed: { ok: false, text: "Gmail couldn’t be connected. Try again." },
	setup: {
		ok: false,
		text: "Gmail sign-in isn’t set up on the server yet. Ask whoever runs the portal."
	}
} as const;

export const load = (async ({ locals, url }) => {
	const { db } = locals;
	const isAdmin = requireOrdersUser(locals).role === "admin";
	const older = url.searchParams.get("older") === "1";
	const vendorId = url.searchParams.get("vendor");
	const [vendor = null] = vendorId
		? await db
				.select({ id: orderVendors.id, name: orderVendors.name })
				.from(orderVendors)
				.where(eq(orderVendors.id, vendorId))
		: [];
	if (vendorId && !vendor) error(404, "This vendor no longer exists.");
	const status = DONE_STATUSES.find((s) => s === url.searchParams.get("status"));
	const emails = await loadEmails(db, { older, vendorId: vendor?.id, status });

	let notice: { ok: boolean; text: string } | null = null;
	const outcome = url.searchParams.get("gmail") ?? "";
	const saved = url.searchParams.get("saved");
	if (isAdmin && Object.hasOwn(OUTCOMES, outcome)) {
		notice = OUTCOMES[outcome as keyof typeof OUTCOMES];
	} else if (isAdmin && saved) {
		const [email] = await db
			.select({
				subject: orderEmails.subject,
				status: orderEmails.status,
				result: orderEmails.result
			})
			.from(orderEmails)
			.where(eq(orderEmails.id, saved))
			.limit(1);
		if (email) {
			const text = email.status === "Reviewed" ? `${email.result}.` : `Saved “${email.subject}”.`;
			notice = { ok: true, text };
		}
	}
	return {
		...emails,
		vendor,
		status: status ?? null,
		today: today(),
		notice,
		gmail: isAdmin ? { connection: await getConnection(db) } : null
	};
}) satisfies PageServerLoad;
