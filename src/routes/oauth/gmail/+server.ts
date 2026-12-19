import { redirect } from "@sveltejs/kit";
import { requireOrdersAdmin } from "$lib/server/orders/access";
import { consentUrl, tokenKeyIsValid } from "$lib/server/orders/gmail";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform, url, cookies }) => {
	requireOrdersAdmin(locals);

	const env = platform?.env;
	if (
		!env?.GOOGLE_CLIENT_ID ||
		!env.GOOGLE_CLIENT_SECRET ||
		!tokenKeyIsValid(env.ORDERS_TOKEN_KEY)
	) {
		console.error("Gmail sign-in is not configured.");
		redirect(302, "/orders/emails?gmail=setup");
	}

	const state = crypto.randomUUID();
	cookies.set("orders_gmail_state", state, {
		path: "/",
		httpOnly: true,
		secure: url.hostname !== "localhost",
		sameSite: "lax",
		maxAge: 600
	});

	redirect(
		302,
		consentUrl({
			clientId: env.GOOGLE_CLIENT_ID,
			redirectUri: `${url.origin}/oauth/gmail/callback`,
			state
		})
	);
};
