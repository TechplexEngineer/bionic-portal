/** Roles that may see orders; parents may not. Shared with the header, so nothing server-only here. */
const ORDERS_ROLES = ["user", "mentor", "admin"];

// The legacy `mentorApproved` flag is not part of the session user and nothing else in the app
// gates on it, so any mentor with a session may use orders.
export const canSeeOrders = (user: { role: string } | null | undefined): boolean =>
	!!user && ORDERS_ROLES.includes(user.role);
