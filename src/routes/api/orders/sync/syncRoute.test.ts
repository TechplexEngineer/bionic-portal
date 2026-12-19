import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "$lib/server/orders/testDb";
import { POST } from "./+server";

const call = (env: Record<string, unknown>, key?: string) =>
	POST({
		request: new Request("https://portal/api/orders/sync", {
			method: "POST",
			headers: key === undefined ? {} : { "x-api-key": key }
		}),
		locals: { db: createTestDb(), user: null },
		platform: { env },
		fetch: vi.fn()
	} as never);

describe("POST /api/orders/sync", () => {
	beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
	afterEach(() => vi.restoreAllMocks());

	it("answers 503 when no key is configured", async () => {
		expect((await call({}, "")).status).toBe(503);
		expect((await call({}, "undefined")).status).toBe(503);
	});

	it("answers 401 for a wrong or missing key, and logs neither", async () => {
		const env = { INTERNAL_API_KEY: "right-key" };
		for (const key of [undefined, "", "wrong-key", "right-ke", "right-key1"]) {
			expect((await call(env, key)).status).toBe(401);
		}
		expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/right|wrong/);
	});

	it("runs the sync and returns counts only", async () => {
		const res = await call({ INTERNAL_API_KEY: "right-key" }, "right-key");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ found: 0, read: 0, waiting: 0 });
	});
});
