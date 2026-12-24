import { env } from "$env/dynamic/private";
import { fail, redirect } from "@sveltejs/kit";
import { isEmail, splitAddresses } from "$lib/communication/addresses";
import { cleanHtml, isBlankHtml, MAX_BODY_CHARS } from "$lib/communication/html";
import { MAX_BATCH_RECIPIENTS } from "$lib/server/brevo";
import { requireParentMailer } from "$lib/server/communication/access";
import {
	PARENT_SENDER,
	sendParentMessage,
	sendTestMessage,
	type NewRecipient
} from "$lib/server/communication/messages";
import { getParentContacts } from "$lib/server/communication/parents";
import type { Actions, PageServerLoad } from "./$types";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

export const load: PageServerLoad = async ({ locals }) => {
	const user = requireParentMailer(locals);
	return {
		...(await getParentContacts(locals.db)),
		from: PARENT_SENDER.email,
		testAddress: user.username,
		messageId: crypto.randomUUID()
	};
};

/** The subject and cleaned body, or what is wrong with them. */
function readMessage(form: FormData) {
	const subject = (form.get("subject")?.toString() ?? "").replace(/\s+/g, " ").trim();
	const typed = form.get("body")?.toString() ?? "";
	if (!subject) return { problem: "Enter a subject." };
	if (subject.length > 200) return { problem: "Keep the subject under 200 characters." };
	if (typed.length > MAX_BODY_CHARS) return { problem: "The message is too long." };
	const bodyHtml = cleanHtml(typed);
	if (isBlankHtml(bodyHtml)) return { problem: "Write a message." };
	return { subject, bodyHtml };
}

function getApiKey(platform: App.Platform | undefined): string | null {
	const apiKey = platform?.env.BREVO_API_KEY || env.BREVO_API_KEY;
	if (apiKey) return apiKey;
	console.error("BREVO_API_KEY is not set, so email to parents can't be sent");
	return null;
}

const NO_KEY = "Email isn't set up on this server, so nothing was sent.";

export const actions: Actions = {
	send: async ({ locals, platform, request, url }) => {
		const user = requireParentMailer(locals);
		const form = await request.formData();
		const id = form.get("messageId")?.toString() ?? "";
		if (!UUID.test(id)) return fail(400, { message: "Reload the page and try again." });

		const message = readMessage(form);
		if (message.problem !== undefined) return fail(400, { message: message.problem });

		const { parents } = await getParentContacts(locals.db);
		const current = new Map(parents.map((parent) => [parent.email, parent]));
		const recipients = new Map<string, NewRecipient>();
		for (const email of form.getAll("parent").map(String)) {
			const parent = current.get(email);
			if (!parent) {
				return fail(409, {
					message: "The parent list changed while you were writing. Check it and send again."
				});
			}
			recipients.set(email, {
				email,
				name: parent.name,
				studentNames: parent.students.join(", "),
				source: "parent"
			});
		}
		for (const email of splitAddresses(form.getAll("additional").join(","))) {
			if (!isEmail(email)) return fail(400, { message: `${email} isn't a valid email address.` });
			if (recipients.has(email)) continue;
			recipients.set(email, { email, name: null, studentNames: null, source: "additional" });
		}
		if (recipients.size === 0) return fail(400, { message: "Choose at least one recipient." });
		if (recipients.size > MAX_BATCH_RECIPIENTS) {
			return fail(400, { message: `Send to ${MAX_BATCH_RECIPIENTS} people or fewer.` });
		}

		const apiKey = getApiKey(platform);
		if (!apiKey) return fail(503, { message: NO_KEY });

		const result = await sendParentMessage(
			locals.db,
			{
				id,
				subject: message.subject,
				bodyHtml: message.bodyHtml,
				recipients: [...recipients.values()],
				sentBy: user
			},
			{ apiKey, origin: url.origin }
		);
		if (result.status === "failed") return fail(502, { message: result.error });
		redirect(303, `/admin/communication/sent/${id}`);
	},

	test: async ({ locals, platform, request }) => {
		const user = requireParentMailer(locals);
		const message = readMessage(await request.formData());
		if (message.problem !== undefined) return fail(400, { message: message.problem });

		const apiKey = getApiKey(platform);
		if (!apiKey) return fail(503, { message: NO_KEY });
		try {
			await sendTestMessage(user.username, message.subject, message.bodyHtml, apiKey);
		} catch (cause) {
			console.error("Test email failed:", cause);
			return fail(502, { message: "The test email couldn't be sent." });
		}
		return { testSentTo: user.username };
	}
};
