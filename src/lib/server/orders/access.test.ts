import { describe, expect, it } from "vitest";
import * as table from "$lib/server/db/schema";
import { addUser, createTestDb } from "./testDb";
import { canSeeOrders } from "$lib/orders/access";
import { displayName, requireOrdersAdmin, requireOrdersUser } from "./access";

const locals = (user: unknown) => ({ user }) as never;
const statusOf = (fn: () => unknown) => {
	try {
		fn();
	} catch (e) {
		return e as { status: number; body: { message: string } };
	}
	throw new Error("did not throw");
};

describe("orders access", () => {
	it.each(["user", "mentor", "admin"])("lets a %s into orders", (role) => {
		const user = { id: "u", username: "u@x.org", role };
		expect(requireOrdersUser(locals(user))).toBe(user);
		expect(canSeeOrders(user)).toBe(true);
	});

	it("refuses parents with 403 and signed-out visitors with 401", () => {
		const parent = { id: "p", username: "p@x.org", role: "parent" };
		const denied = statusOf(() => requireOrdersUser(locals(parent)));
		expect(denied.status).toBe(403);
		expect(denied.body.message).toBe("You don't have access to orders.");
		expect(statusOf(() => requireOrdersUser(locals(null))).status).toBe(401);
		expect(canSeeOrders(parent)).toBe(false);
		expect(canSeeOrders(null)).toBe(false);
	});

	it("only lets admins through requireOrdersAdmin", () => {
		const admin = { id: "a", username: "a@x.org", role: "admin" };
		expect(requireOrdersAdmin(locals(admin))).toBe(admin);
		for (const role of ["user", "mentor"]) {
			const denied = statusOf(() =>
				requireOrdersAdmin(locals({ id: "x", username: "x@x.org", role }))
			);
			expect(denied.status).toBe(403);
			expect(denied.body.message).toBe("Only admins can do that.");
		}
		expect(statusOf(() => requireOrdersAdmin(locals(null))).status).toBe(401);
	});

	it("treats a mentor with the legacy mentorApproved flag off like any mentor", () => {
		// mentorApproved is no longer enforced anywhere (SOPs grant access regardless) and is not
		// part of the session user, so it cannot gate orders.
		const mentor = { id: "m", username: "m@x.org", role: "mentor", mentorApproved: false };
		expect(canSeeOrders(mentor)).toBe(true);
	});
});

describe("displayName", () => {
	it("uses the student name, then the mentor name, then the email local part", async () => {
		const db = createTestDb();
		const student = addUser(db, "user", "kid@school.org");
		const mentor = addUser(db, "mentor", "coach@work.org");
		const other = addUser(db, "admin", "someone@else.org");
		await db
			.insert(table.students)
			.values({ userid: "kid@school.org", firstName: "Kim", lastName: "Lee" });
		await db.insert(table.mentorProfiles).values({
			userId: mentor.id,
			firstName: "Sam",
			lastName: "Ortiz",
			phone: "1",
			company: "Co",
			tshirtSize: "M",
			firstAlumni: "no"
		});
		expect(await displayName(db, student)).toBe("Kim Lee");
		expect(await displayName(db, mentor)).toBe("Sam Ortiz");
		expect(await displayName(db, other)).toBe("someone");
	});
});
