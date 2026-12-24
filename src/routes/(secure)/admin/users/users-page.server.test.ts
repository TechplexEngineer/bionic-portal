import { expect, it } from "vitest";
import { user } from "$lib/server/db/schema";
import { createTestDb } from "$lib/server/communication/testDb";
import { load as loadUsers } from "./+page.server";
import { load as loadUser } from "./[userid]/+page.server";

it("never sends password hashes to the browser", async () => {
	const db = createTestDb();
	await db
		.insert(user)
		.values({ id: "m", username: "m@example.org", role: "mentor", passwordHash: "secret-hash" });
	const event = {
		locals: { db, user: { id: "a", username: "a@example.org", role: "admin" } },
		params: { userid: "m" }
	} as never;

	const list = await loadUsers(event);
	const edit = await loadUser(event);
	expect(list).toMatchObject({
		users: [{ id: "m", username: "m@example.org", role: "mentor", canEmailParents: false }]
	});
	expect(edit).toMatchObject({ currentUser: { username: "m@example.org", role: "mentor" } });
	expect(JSON.stringify([list, edit])).not.toMatch(/secret-hash|passwordHash/);
});
