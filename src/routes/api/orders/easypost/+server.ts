import { json } from "@sveltejs/kit";
import { parseTracker, saveTracker, verifySignature } from "$lib/server/orders/easypost";
import type { RequestHandler } from "./$types";

// EasyPost calls this without a login; the signature is the only credential.
export const POST: RequestHandler = async ({ request, platform, locals }) => {
	const secret = platform?.env?.EASYPOST_WEBHOOK_SECRET;
	if (!secret) {
		console.error("EasyPost webhook secret is not configured.");
		return json({ error: "Not configured" }, { status: 503 });
	}

	const raw = await request.text();
	if (!(await verifySignature(raw, request.headers.get("x-hmac-signature"), secret))) {
		return json({ error: "Bad signature" }, { status: 401 });
	}

	let event: { description?: unknown; result?: { object?: unknown } | null };
	try {
		event = JSON.parse(raw);
	} catch {
		return json({ error: "Bad JSON" }, { status: 400 });
	}

	if (
		typeof event?.description !== "string" ||
		!event.description.startsWith("tracker.") ||
		event.result?.object !== "Tracker"
	) {
		return json({ ignored: true });
	}
	const tracker = parseTracker(event.result);
	if (!tracker) {
		console.error("EasyPost sent a tracker we could not read.");
		return json({ ignored: true });
	}

	try {
		return json({ updated: await saveTracker(locals.db, tracker) });
	} catch (e) {
		console.error("EasyPost webhook failed.", e instanceof Error ? e.name : "error");
		return json({ error: "Could not save" }, { status: 500 });
	}
};
