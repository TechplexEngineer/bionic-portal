import { fail, redirect } from "@sveltejs/kit";
import { and, eq } from "drizzle-orm";
import * as table from "$lib/server/db/schema";
import * as auth from "$lib/server/auth";
import { canWriteAdmin } from "$lib/server/adminAccess";
import type { Actions, PageServerLoad } from "./$types";

export const load = (async ({ locals }) => {
	// Everything returned here reaches the browser, so name the columns: never the password hash.
	const users = await locals.db.query.user.findMany({
		columns: { id: true, username: true, role: true, canEmailParents: true }
	});
	return {
		users,
		canChangeEmailAccess: canWriteAdmin(locals.user),
		canImpersonate: locals.user?.username.trim().toLowerCase() === "blake@team4909.org"
	};
}) satisfies PageServerLoad;

export const actions: Actions = {
	delete: async ({ locals, request }) => {
		const formData = await request.formData();
		const id = formData.get("id");

		if (typeof id !== "string" || id.trim() === "") {
			return fail(400, { message: "Invalid user ID" });
		}

		if (locals.user?.id === id) {
			return fail(400, { message: "You cannot delete your own account" });
		}

		await locals.db.delete(table.user).where(eq(table.user.id, id));
		return { success: true };
	},

	setEmailAccess: async ({ locals, request }) => {
		if (!canWriteAdmin(locals.user)) {
			return fail(403, { message: "Only admins can change who can email parents" });
		}

		const formData = await request.formData();
		const id = formData.get("id");
		if (typeof id !== "string" || id.trim() === "") {
			return fail(400, { message: "Invalid user ID" });
		}

		const updated = await locals.db
			.update(table.user)
			.set({ canEmailParents: formData.get("allowed") === "on" })
			.where(and(eq(table.user.id, id), eq(table.user.role, "mentor")))
			.returning({ id: table.user.id });
		if (updated.length === 0) {
			return fail(409, { message: "That user isn't a mentor anymore. Reload the page." });
		}
		return { success: true };
	},

	impersonate: async ({ cookies, locals, request, url }) => {
		if (locals.user?.username.trim().toLowerCase() !== "blake@team4909.org") {
			return fail(403, { message: "Only Blake can impersonate users" });
		}

		const formData = await request.formData();
		const id = formData.get("id");
		if (typeof id !== "string" || id.trim() === "") {
			return fail(400, { message: "Invalid user ID" });
		}
		if (locals.user.id === id) {
			return fail(400, { message: "You cannot impersonate yourself" });
		}

		const target = await locals.db.query.user.findFirst({
			where: (user, { eq }) => eq(user.id, id)
		});
		if (!target) {
			return fail(404, { message: "User not found" });
		}

		const originToken = cookies.get(auth.sessionCookieName);
		if (!originToken) {
			return fail(401, { message: "Your session has expired" });
		}

		const targetToken = auth.generateSessionToken();
		const targetSession = await auth.createSession(targetToken, target.id, locals.db);
		cookies.set(auth.impersonationOriginCookieName, originToken, {
			path: "/",
			httpOnly: true,
			sameSite: "lax",
			secure: url.protocol === "https:",
			maxAge: 60 * 60
		});
		auth.setSessionTokenCookie(cookies, targetToken, targetSession.expiresAt);
		throw redirect(303, "/dashboard");
	}
};
