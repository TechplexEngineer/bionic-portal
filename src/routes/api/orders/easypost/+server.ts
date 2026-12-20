import { json } from "@sveltejs/kit";
import { parseTracker, saveTracker, verifySignature } from "$lib/server/orders/easypost";
import type { RequestHandler } from "./$types";

const MAX_BODY_BYTES = 256 * 1024;

/** The body as text, or null as soon as it is too large. */
async function readBody(request: Request): Promise<string | null> {
	if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
	if (!request.body) return "";
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const reader = request.body.getReader();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > MAX_BODY_BYTES) {
			await reader.cancel();
			return null;
		}
		text += decoder.decode(value, { stream: true });
	}
}

// EasyPost calls this without a login; the signature is the only credential.
export const POST: RequestHandler = async ({ request, platform, locals }) => {
	const secret = platform?.env?.EASYPOST_WEBHOOK_SECRET;
	if (!secret) {
		console.error("EasyPost webhook secret is not configured.");
		return json({ error: "Not configured" }, { status: 503 });
	}

	const raw = await readBody(request);
	if (raw === null) return json({ error: "Too large" }, { status: 413 });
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
