import { describe, expect, it } from "vitest";
import { open, seal } from "./secretBox";

const key = (fill: number, len = 32) => btoa(String.fromCharCode(...new Array(len).fill(fill)));

describe("secretBox", () => {
	it("round-trips and does not repeat itself", async () => {
		const a = await seal("refresh-token-é", key(1));
		const b = await seal("refresh-token-é", key(1));
		expect(a).not.toBe(b);
		expect(a).not.toContain("refresh-token");
		expect(await open(a, key(1))).toBe("refresh-token-é");
	});

	it("fails on a wrong key or tampered text", async () => {
		const sealed = await seal("secret", key(1));
		await expect(open(sealed, key(2))).rejects.toThrow();
		await expect(open(sealed.slice(0, -4) + "AAAA", key(1))).rejects.toThrow();
	});

	it("rejects a key that is not 32 bytes", async () => {
		await expect(seal("x", key(1, 16))).rejects.toThrow(/32 bytes/);
		await expect(open("AAAA", key(1, 31))).rejects.toThrow(/32 bytes/);
	});
});
