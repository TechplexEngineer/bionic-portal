import { requireParentMailer } from "$lib/server/communication/access";
import { listMessages } from "$lib/server/communication/messages";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
	requireParentMailer(locals);
	return { messages: await listMessages(locals.db) };
};
