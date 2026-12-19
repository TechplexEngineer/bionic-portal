import { checkedText } from "$lib/orders/format";
import { displayName, requireOrdersUser } from "$lib/server/orders/access";
import { countToReview } from "$lib/server/orders/queries";
import { lastChecked } from "$lib/server/orders/sync";
import type { LayoutServerLoad } from "./$types";

export const load = (async ({ locals }) => {
	const user = requireOrdersUser(locals);
	const [toReview, checked, name] = await Promise.all([
		countToReview(locals.db),
		lastChecked(locals.db),
		displayName(locals.db, user)
	]);
	return { isAdmin: user.role === "admin", toReview, checkedText: checkedText(checked), name };
}) satisfies LayoutServerLoad;
