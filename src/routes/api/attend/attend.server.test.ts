import { expect, it, vi } from "vitest";
import { GET } from "./+server";

vi.mock("$env/dynamic/private", () => ({ env: { INTERNAL_API_KEY: "test-expected" } }));

it("refuses a wrong key without logging either key", async () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	const request = new Request("http://localhost/api/attend", {
		headers: { "x-api-key": "test-provided" }
	});
	const response = await GET({ locals: {}, request } as never);
	expect(response.status).toBe(401);
	const logged = JSON.stringify(log.mock.calls);
	log.mockRestore();
	expect(logged).not.toContain("test-expected");
	expect(logged).not.toContain("test-provided");
});
