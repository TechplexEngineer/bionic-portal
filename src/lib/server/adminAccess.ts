import { canEmailParents } from "$lib/communication/access";

type User = App.Locals["user"];

export function canAccessAdmin(user: User) {
	return user?.role === "admin" || user?.role === "mentor";
}

export function canWriteAdmin(user: User) {
	return user?.role === "admin";
}

export function canWriteAdminRequest(pathname: string, method: string, user: User) {
	if (!pathname.startsWith("/admin") || method === "GET") return true;
	// The one part of /admin that a mentor can submit to, once an admin allows it.
	if (pathname === "/admin/communication") return canEmailParents(user);
	return canWriteAdmin(user);
}
