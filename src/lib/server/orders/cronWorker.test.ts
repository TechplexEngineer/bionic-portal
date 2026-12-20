import { describe, expect, it, vi } from "vitest";
import worker from "../../../../workers/orders-cron/index.js";

const run = (status: number) => {
	const fetch = vi.fn(async () => new Response("x", { status }));
	return { fetch, done: worker.scheduled({}, { PORTAL: { fetch }, INTERNAL_API_KEY: "key" }) };
};

describe("orders cron Worker", () => {
	it("posts to the portal with the key", async () => {
		const { fetch, done } = run(200);
		await done;
		expect(fetch).toHaveBeenCalledExactlyOnceWith("https://portal/api/orders/sync", {
			method: "POST",
			headers: { "x-api-key": "key" }
		});
	});

	it("fails when the portal does not answer with success", async () => {
		await expect(run(503).done).rejects.toThrow("503");
	});
});
