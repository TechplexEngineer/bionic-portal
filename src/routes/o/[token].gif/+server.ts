import { recordOpen } from "$lib/server/communication/messages";
import type { RequestHandler } from "./$types";

// The smallest transparent 1x1 GIF.
const PIXEL = Uint8Array.from(
	atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
	(character) => character.charCodeAt(0)
);

const pixel = () =>
	new Response(PIXEL, {
		headers: {
			"content-type": "image/gif",
			"cache-control": "no-store, no-cache, must-revalidate, private, max-age=0"
		}
	});

/** Public: mail apps load this. The answer never shows whether the token is real. */
export const GET: RequestHandler = async ({ params, locals }) => {
	try {
		await recordOpen(locals.db, params.token);
	} catch (cause) {
		console.error("Could not record an email open:", cause);
	}
	return pixel();
};

// Without this, SvelteKit answers HEAD with GET, and link checkers would count as opens.
export const HEAD: RequestHandler = () => pixel();
