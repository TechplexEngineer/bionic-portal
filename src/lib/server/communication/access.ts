import { error } from "@sveltejs/kit";
import { canEmailParents } from "$lib/communication/access";

/** Every Communication load and action calls this; hiding the tab isn't the protection. */
export function requireParentMailer(locals: Pick<App.Locals, "user">) {
	const user = locals.user;
	if (!user) error(401);
	if (!canEmailParents(user)) error(403, "An admin hasn't given you access to email parents.");
	return user;
}
