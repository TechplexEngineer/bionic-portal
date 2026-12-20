import { redirect } from "@sveltejs/kit";
import { requireOrdersAdmin } from "$lib/server/orders/access";
import { exchangeCode, saveConnection, tokenKeyIsValid } from "$lib/server/orders/gmail";
import type { RequestHandler } from "./$types";

const COOKIE = "orders_gmail_state";

function sameText(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

export const GET: RequestHandler = async ({ locals, platform, url, cookies, fetch }) => {
	requireOrdersAdmin(locals);

	const expected = cookies.get(COOKIE);
	cookies.delete(COOKIE, { path: "/" });

	const state = url.searchParams.get("state");
	const code = url.searchParams.get("code");
	const env = platform?.env;
	const stateOk = !!expected && !!state && sameText(expected, state);

	let connected = false;
	if (
		stateOk &&
		code &&
		!url.searchParams.get("error") &&
		env?.GOOGLE_CLIENT_ID &&
		env.GOOGLE_CLIENT_SECRET &&
		tokenKeyIsValid(env.ORDERS_TOKEN_KEY)
	) {
		try {
			const connection = await exchangeCode(
				{
					clientId: env.GOOGLE_CLIENT_ID,
					clientSecret: env.GOOGLE_CLIENT_SECRET,
					redirectUri: `${url.origin}/oauth/gmail/callback`,
					code
				},
				fetch
			);
			await saveConnection(locals.db, connection, env.ORDERS_TOKEN_KEY!);
			connected = true;
		} catch (e) {
			console.error("Gmail connection failed.", e instanceof Error ? e.name : "error");
		}
	}

	redirect(302, `/orders/emails?gmail=${connected ? "connected" : "failed"}`);
};
