import { error } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { mentorProfiles, students } from "$lib/server/db/schema";

type OrdersUser = NonNullable<App.Locals["user"]>;

const ORDERS_ROLES = ["user", "mentor", "admin"];

// The legacy `mentorApproved` flag is not part of the session user and nothing else in the app
// gates on it, so any mentor with a session may use orders.
export function canSeeOrders(user: { role: string } | null | undefined): boolean {
	return !!user && ORDERS_ROLES.includes(user.role);
}

export function requireOrdersUser(locals: Pick<App.Locals, "user">): OrdersUser {
	const user = locals.user;
	if (!user) error(401);
	if (!canSeeOrders(user)) error(403, "You don't have access to orders.");
	return user;
}

export function requireOrdersAdmin(locals: Pick<App.Locals, "user">): OrdersUser {
	const user = requireOrdersUser(locals);
	if (user.role !== "admin") error(403, "Only admins can do that.");
	return user;
}

export async function displayName(
	db: DbInstance,
	user: Pick<OrdersUser, "id" | "username">
): Promise<string> {
	const [student] = await db
		.select({ firstName: students.firstName, lastName: students.lastName })
		.from(students)
		.where(eq(students.userid, user.username))
		.limit(1);
	if (student) return `${student.firstName} ${student.lastName}`.trim();
	const [mentor] = await db
		.select({ firstName: mentorProfiles.firstName, lastName: mentorProfiles.lastName })
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, user.id))
		.limit(1);
	if (mentor) return `${mentor.firstName} ${mentor.lastName}`.trim();
	return user.username.split("@")[0];
}
