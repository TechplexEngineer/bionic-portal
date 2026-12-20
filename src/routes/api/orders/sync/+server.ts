import { json } from "@sveltejs/kit";
import { constantTimeEqual } from "@oslojs/crypto/subtle";
import { syncOrders } from "$lib/server/orders/sync";
import type { RequestHandler } from "./$types";

const digest = async (text: string) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

// The cron Worker calls this without a login; the key is the only credential.
export const POST: RequestHandler = async ({ request, platform, locals, fetch }) => {
	const expected = platform?.env?.INTERNAL_API_KEY;
	if (!expected) {
		console.error("The order sync key is not configured.");
		return json({ error: "Not configured" }, { status: 503 });
	}
	const given = request.headers.get("x-api-key") ?? "";
	if (!constantTimeEqual(await digest(given), await digest(expected))) {
		return json({ error: "Unauthorized" }, { status: 401 });
	}

	const { found, read, waiting } = await syncOrders({ db: locals.db, env: platform.env, fetch });
	return json({ found, read, waiting });
};
