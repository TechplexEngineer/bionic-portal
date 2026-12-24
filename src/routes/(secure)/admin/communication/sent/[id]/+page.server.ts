import { error } from "@sveltejs/kit";
import { requireParentMailer } from "$lib/server/communication/access";
import { getMessage } from "$lib/server/communication/messages";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
	requireParentMailer(locals);
	const found = await getMessage(locals.db, params.id);
	if (!found) error(404, "Message not found");
	return found;
};
