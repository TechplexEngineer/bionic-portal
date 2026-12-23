import { error, fail, redirect, type RequestEvent } from "@sveltejs/kit";
import { today } from "$lib/orders/format";
import { toDraft } from "$lib/orders/review";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "$lib/server/orders/access";
import {
	keepAsIs,
	loadEmail,
	loadVendorNames,
	saveReview,
	updateFromEmail,
	type Conflict,
	type ReviewRequest,
	type ReviewResult
} from "$lib/server/orders/review";
import { parseReadings, parseShown } from "$lib/server/orders/reviewForm";
import { rereadEmail } from "$lib/server/orders/sync";
import type { Actions, PageServerLoad } from "./$types";

/** For people who can't act on it: what is wrong, and who will look. */
const reasonForOthers = (reason: string) =>
	reason && `${reason.split(". ")[0].replace(/\.$/, "")}. An admin needs to check it.`;

export const load = (async ({ locals, params, platform }) => {
	const isAdmin = requireOrdersUser(locals).role === "admin";
	const found = await loadEmail(locals.db, params.id);
	if (!found) error(404, "This email no longer exists.");
	const { gmailId, attachments, reason, ...email } = found;
	const bucket = platform?.env.FORMS_BUCKET;
	// Not knowing is the same as not having it: the rest of the page must still work.
	const hasFile = async (key: string) => {
		try {
			return !!(await bucket?.head(key));
		} catch {
			return false;
		}
	};
	const files = await Promise.all(
		attachments.map(async ({ id, filename, contentType, r2Key }) => ({
			id,
			filename,
			isPdf: contentType === "application/pdf",
			missing: !(await hasFile(r2Key))
		}))
	);
	return {
		email: {
			...email,
			reason: isAdmin ? reason : reasonForOthers(reason),
			files,
			gmailUrl: isAdmin
				? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(gmailId)}`
				: null
		},
		vendors: isAdmin ? await loadVendorNames(locals.db) : [],
		today: today()
	};
}) satisfies PageServerLoad;

type Event = Pick<RequestEvent, "locals" | "params" | "request">;
type Failed = { message: string; conflicts?: Conflict[] };
const refuse = (status: number, message: string, conflicts?: Conflict[]) =>
	fail<Failed>(status, { message, ...(conflicts ? { conflicts } : {}) });

async function decide(
	{ locals, params, request }: Event,
	act: (shown: ReviewRequest, form: FormData) => Promise<ReviewResult>
) {
	const admin = requireOrdersAdmin(locals);
	const form = await request.formData();
	const shown = parseShown(form);
	if (!shown) return refuse(400, "Something is missing. Reload the page and try again.");
	let done: ReviewResult;
	try {
		const name = await displayName(locals.db, admin);
		done = await act({ emailId: params.id!, admin: name, ...shown }, form);
	} catch (e) {
		// Only the kind of error: messages can quote the email.
		console.error("An order email could not be saved.", e instanceof Error ? e.name : "error");
		return refuse(500, "Couldn’t save this. Try again.");
	}
	if (!done.ok) return refuse(done.status, done.message, done.conflicts);
	redirect(303, `/orders/emails?saved=${encodeURIComponent(params.id!)}`);
}

export const actions = {
	save: (event) =>
		decide(event, async (shown, form) => {
			const parsed = parseReadings(form);
			if (parsed.problem !== undefined) {
				return { ok: false, status: 400, message: parsed.problem };
			}
			return saveReview(event.locals.db, { ...shown, readings: parsed.readings });
		}),
	update: (event) => decide(event, (shown) => updateFromEmail(event.locals.db, shown)),
	keep: (event) => decide(event, (shown) => keepAsIs(event.locals.db, shown)),
	reread: async ({ locals, params, platform, request, fetch }) => {
		requireOrdersAdmin(locals);
		const type = (await request.formData()).get("type");
		if (type !== "order" && type !== "shipping") {
			return refuse(400, "Choose what this email is.");
		}
		const deps = { db: locals.db, env: platform!.env, fetch };
		const done = await rereadEmail(deps, params.id, type);
		if (!done.ok) return refuse(done.status, done.message);
		return { drafts: done.readings.map(toDraft), note: done.note };
	}
} satisfies Actions;
