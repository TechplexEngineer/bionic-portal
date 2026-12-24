import { and, eq } from "drizzle-orm";
import { isEmail, splitAddresses } from "$lib/communication/addresses";
import type { DbInstance } from "$lib/server/db";
import { parentProfiles, parentStudentLinks, students, user } from "$lib/server/db/schema";

export type ParentContact = { email: string; name: string | null; students: string[] };

/**
 * Everyone who gets a message to all parents, one entry per address, from student records and
 * linked parent accounts. Hidden students are left out. `unreachable` names the students with no
 * usable parent address.
 */
export async function getParentContacts(db: DbInstance) {
	const visible = await db
		.select({
			id: students.userid,
			firstName: students.firstName,
			lastName: students.lastName,
			parentNames: students.parentNames,
			parentEmails: students.parentEmails
		})
		.from(students)
		.where(eq(students.hidden, false));
	const linked = await db
		.select({
			studentId: parentStudentLinks.studentId,
			username: user.username,
			email: parentProfiles.email,
			firstName: parentProfiles.firstName,
			lastName: parentProfiles.lastName
		})
		.from(parentStudentLinks)
		.innerJoin(
			students,
			and(eq(students.userid, parentStudentLinks.studentId), eq(students.hidden, false))
		)
		.innerJoin(user, eq(user.id, parentStudentLinks.parentId))
		.leftJoin(parentProfiles, eq(parentProfiles.userId, parentStudentLinks.parentId));

	const contacts = new Map<string, ParentContact>();
	const add = (email: string, name: string | null, student: string) => {
		const contact = contacts.get(email) ?? { email, name: null, students: [] };
		contact.name ||= name;
		if (!contact.students.includes(student)) contact.students.push(student);
		contacts.set(email, contact);
	};

	const unreachable: string[] = [];
	for (const student of visible) {
		const studentName = `${student.firstName} ${student.lastName}`.trim();
		let reached = false;

		for (const link of linked.filter((row) => row.studentId === student.id)) {
			const email = [link.email, link.username]
				.map((address) => address?.trim().toLowerCase() ?? "")
				.find(isEmail);
			if (!email) continue;
			add(email, [link.firstName, link.lastName].filter(Boolean).join(" ") || null, studentName);
			reached = true;
		}

		const emails = splitAddresses(student.parentEmails);
		const names = (student.parentNames ?? "")
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean);
		emails.forEach((email, index) => {
			if (!isEmail(email)) return;
			// Names and addresses are separate lists, so only pair them up when they line up.
			add(email, names.length === emails.length ? names[index] : null, studentName);
			reached = true;
		});

		if (!reached) unreachable.push(studentName);
	}

	const parents = [...contacts.values()].sort((a, b) =>
		(a.name ?? a.email).localeCompare(b.name ?? b.email)
	);
	return { parents, unreachable: unreachable.sort((a, b) => a.localeCompare(b)) };
}
