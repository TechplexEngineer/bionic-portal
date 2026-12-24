import { canEmailParents } from "$lib/communication/access";
import type { Page } from "$lib/components/DashHeader.svelte";

export const adminNavPages: Page[] = [
	{
		name: "Dashboard",
		route: "/admin",
		nested: [
			{
				name: "Overview",
				route: "/admin"
			}
		]
	},
	{
		name: "Users",
		route: "/admin/users",
		nested: [
			{
				name: "Overview",
				route: "/admin/users"
			},
			{
				name: "Create User",
				route: "/admin/users/new"
			},
			{
				name: "Students",
				route: "/admin/users/students"
			},
			{
				name: "Import Students",
				route: "/admin/users/students/import"
			},
			{
				name: "Student Attendance",
				route: "/admin/users/students/attendance"
			},
			{
				name: "Parents",
				route: "/admin/users/parents"
			}
		]
	},
	{
		name: "Events",
		route: "/admin/events",
		nested: [
			{
				name: "Overview",
				route: "/admin/events"
			},
			{
				name: "Add Event",
				route: "/admin/events/add"
			},
			{
				name: "Import Events",
				route: "/admin/events/import"
			},
			{
				name: "Carpools",
				route: "/admin/events/carpools"
			}
		]
	},
	{
		name: "Forms",
		route: "/admin/forms",
		nested: [
			{ name: "Overview", route: "/admin/forms" },
			{ name: "Create Form", route: "/admin/forms/new" }
		]
	},
	{
		name: "Communication",
		route: "/admin/communication",
		nested: [
			{ name: "New message", route: "/admin/communication" },
			{ name: "Sent messages", route: "/admin/communication/sent" }
		]
	},
	{
		name: "Shop",
		route: "/admin/shop",
		nested: [
			{
				name: "Locations",
				route: "/admin/shop"
			}
		]
	},
	{
		name: "SOPs",
		route: "/sops",
		nested: [
			{
				name: "Overview",
				route: "/sops"
			}
		]
	}
];

export function adminNavPagesFor(user: App.Locals["user"] | undefined): Page[] {
	return adminNavPages.filter(
		(page) => page.route !== "/admin/communication" || canEmailParents(user)
	);
}
