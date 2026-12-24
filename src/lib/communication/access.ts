/** Admins always can. Mentors can only once an admin turns it on for them on the Users page. */
export function canEmailParents(user: App.Locals["user"] | undefined): boolean {
	return user?.role === "admin" || (user?.role === "mentor" && user.canEmailParents === true);
}
