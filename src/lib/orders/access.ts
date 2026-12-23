/** Roles that may see orders; parents may not. Shared with the header, so nothing server-only here. */
const ORDERS_ROLES = ["user", "mentor", "admin"];

// The legacy `mentorApproved` flag is not part of the session user and nothing else in the app
// gates on it, so any mentor with a session may use orders.
export const canSeeOrders = (user: { role: string } | null | undefined): boolean =>
	!!user && ORDERS_ROLES.includes(user.role);

/** Who may merge, separate and remove inventory items and run the yearly count; students may not. */
export const canManageItems = (user: { role: string } | null | undefined): boolean =>
	user?.role === "mentor" || user?.role === "admin";
