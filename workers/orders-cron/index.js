/**
 * Asks the portal to check for order emails. SvelteKit's Worker has no scheduled handler of its own.
 * @typedef {{ PORTAL: { fetch: (url: string, init: RequestInit) => Promise<Response> }, INTERNAL_API_KEY: string }} Env
 */
export default {
	/** @param {unknown} _event @param {Env} env */
	async scheduled(_event, env) {
		const response = await env.PORTAL.fetch("https://portal/api/orders/sync", {
			method: "POST",
			headers: { "x-api-key": env.INTERNAL_API_KEY }
		});
		// Throwing marks the run as failed in Cloudflare.
		if (!response.ok) throw new Error(`The order sync answered ${response.status}.`);
	}
};
