import { describe, expect, it } from "vitest";
import { adminNavPages, adminNavPagesFor } from "./adminNavigation";

describe("admin navigation", () => {
	it("includes direct links to the dashboard sections and SOPs", () => {
		expect(adminNavPages.map(({ name, route }) => [name, route])).toEqual([
			["Dashboard", "/admin"],
			["Users", "/admin/users"],
			["Events", "/admin/events"],
			["Forms", "/admin/forms"],
			["Communication", "/admin/communication"],
			["Shop", "/admin/shop"],
			["SOPs", "/sops"]
		]);
		expect(adminNavPages.find(({ name }) => name === "Users")?.nested).toEqual([
			{ name: "Overview", route: "/admin/users" },
			{ name: "Create User", route: "/admin/users/new" },
			{ name: "Students", route: "/admin/users/students" },
			{ name: "Import Students", route: "/admin/users/students/import" },
			{ name: "Student Attendance", route: "/admin/users/students/attendance" },
			{ name: "Parents", route: "/admin/users/parents" }
		]);
		expect(adminNavPages.at(-1)?.nested).toEqual([{ name: "Overview", route: "/sops" }]);
	});

	it("shows Communication only to people who can email parents", () => {
		const sees = (role: string, canEmailParents = false) =>
			adminNavPagesFor({ role, canEmailParents } as never).some(
				({ name }) => name === "Communication"
			);
		expect(sees("admin")).toBe(true);
		expect(sees("mentor", true)).toBe(true);
		expect(sees("mentor")).toBe(false);
		expect(sees("parent", true)).toBe(false);
	});
});
