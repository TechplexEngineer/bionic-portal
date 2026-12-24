import { describe, expect, it } from "vitest";
import { canAccessAdmin, canWriteAdmin, canWriteAdminRequest } from "./adminAccess";

describe("admin access", () => {
	it("allows mentors and admins to read admin pages", () => {
		expect(canAccessAdmin({ role: "mentor" } as never)).toBe(true);
		expect(canAccessAdmin({ role: "admin" } as never)).toBe(true);
		expect(canAccessAdmin({ role: "user" } as never)).toBe(false);
	});

	it("allows only admins to write", () => {
		expect(canWriteAdmin({ role: "admin" } as never)).toBe(true);
		expect(canWriteAdmin({ role: "mentor" } as never)).toBe(false);
	});

	it("blocks mentor writes under the admin route while allowing reads", () => {
		const mentor = { role: "mentor" } as never;
		expect(canWriteAdminRequest("/admin/events", "POST", mentor)).toBe(false);
		expect(canWriteAdminRequest("/admin/events", "GET", mentor)).toBe(true);
		expect(canWriteAdminRequest("/compete", "POST", mentor)).toBe(true);
	});

	it("lets a mentor with email access submit to Communication and nothing else", () => {
		const path = "/admin/communication";
		const allowed = { role: "mentor", canEmailParents: true } as never;
		expect(canWriteAdminRequest(path, "POST", allowed)).toBe(true);
		expect(canWriteAdminRequest("/admin/users", "POST", allowed)).toBe(false);
		expect(canWriteAdminRequest("/admin/communications", "POST", allowed)).toBe(false);
		expect(canWriteAdminRequest(path, "POST", { role: "mentor" } as never)).toBe(false);
		expect(
			canWriteAdminRequest(path, "POST", { role: "parent", canEmailParents: true } as never)
		).toBe(false);
		expect(canWriteAdminRequest(path, "POST", null)).toBe(false);
	});
});
