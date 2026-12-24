import { encodeBase64url } from "@oslojs/encoding";
import { count, desc, eq, sql } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { EmailRejectedError, sendBatchEmail, sendEmail } from "$lib/server/brevo";
import { emailMessages, emailRecipients } from "$lib/server/db/schema";
import { inChunks, runBatch } from "$lib/server/orders/batch";

/** Must be an approved sender in Brevo. Replies go here too. */
export const PARENT_SENDER = { name: "Team 4909 Bionics", email: "blake@team4909.org" };

export type NewRecipient = {
	email: string;
	name: string | null;
	studentNames: string | null;
	source: "parent" | "additional";
};

type NewMessage = {
	id: string;
	subject: string;
	/** Already cleaned. */
	bodyHtml: string;
	recipients: NewRecipient[];
	sentBy: { id: string; username: string };
};

type SendOptions = { apiKey: string; origin: string };

function emailDocument(bodyHtml: string, pixel = ""): string {
	// Brevo fills in {{ }} placeholders, so braces the sender typed are written as entities.
	const body = bodyHtml.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
	return `<!doctype html><html><body><div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">${body}</div>${pixel}</body></html>`;
}

/**
 * Saves the message, then sends it. The id comes from the page, so submitting the same page twice
 * finds the first message ("duplicate") instead of sending again.
 */
export async function sendParentMessage(
	db: DbInstance,
	message: NewMessage,
	{ apiKey, origin }: SendOptions
): Promise<{ status: "sent" | "duplicate" } | { status: "failed"; error: string }> {
	const recipients = message.recipients.map((recipient) => ({
		...recipient,
		id: crypto.randomUUID(),
		messageId: message.id,
		openToken: encodeBase64url(crypto.getRandomValues(new Uint8Array(18)))
	}));

	const isSaved = async () =>
		(
			await db
				.select({ id: emailMessages.id })
				.from(emailMessages)
				.where(eq(emailMessages.id, message.id))
		).length > 0;
	if (await isSaved()) return { status: "duplicate" };
	try {
		await runBatch(db, [
			db.insert(emailMessages).values({
				id: message.id,
				subject: message.subject,
				bodyHtml: message.bodyHtml,
				fromEmail: PARENT_SENDER.email,
				sentByUserId: message.sentBy.id,
				sentByEmail: message.sentBy.username,
				createdAt: new Date()
			}),
			// 10 columns a row, and D1 allows 100 values a statement.
			...inChunks(recipients, 10).map((rows) => db.insert(emailRecipients).values(rows))
		]);
	} catch (cause) {
		// Two submits at the same moment: the other one saved it first and is sending it.
		if (await isSaved()) return { status: "duplicate" };
		throw cause;
	}

	const finish = (values: Partial<typeof emailMessages.$inferInsert>) =>
		db.update(emailMessages).set(values).where(eq(emailMessages.id, message.id));

	try {
		await sendBatchEmail(
			recipients.map(({ email, name, openToken }) => ({
				email,
				...(name ? { name } : {}),
				params: { token: openToken }
			})),
			message.subject,
			emailDocument(
				message.bodyHtml,
				`<img src="${origin}/o/{{params.token}}.gif" width="1" height="1" alt="">`
			),
			apiKey,
			PARENT_SENDER
		);
	} catch (cause) {
		console.error(`Email to parents ${message.id} failed:`, cause);
		const error =
			cause instanceof EmailRejectedError
				? "Brevo refused the message, so nobody was emailed."
				: "Brevo didn't confirm the message, so some emails may have gone out. Check Brevo before sending it again.";
		await finish({ status: "failed", error });
		return { status: "failed", error };
	}

	try {
		await finish({ status: "sent", sentAt: new Date() });
	} catch (cause) {
		// The emails are on their way. Reporting a failure here would invite a second send.
		console.error(`Email to parents ${message.id} was sent but not marked as sent:`, cause);
	}
	return { status: "sent" };
}

/** A copy for the sender only: not logged and not tracked. */
export async function sendTestMessage(
	to: string,
	subject: string,
	bodyHtml: string,
	apiKey: string
) {
	await sendEmail(
		[{ email: to }],
		`[Test] ${subject}`,
		emailDocument(bodyHtml),
		apiKey,
		PARENT_SENDER
	);
}

export async function listMessages(db: DbInstance) {
	return db
		.select({
			id: emailMessages.id,
			subject: emailMessages.subject,
			sentByEmail: emailMessages.sentByEmail,
			status: emailMessages.status,
			createdAt: emailMessages.createdAt,
			recipients: count(emailRecipients.id),
			opened: count(emailRecipients.firstOpenedAt)
		})
		.from(emailMessages)
		.leftJoin(emailRecipients, eq(emailRecipients.messageId, emailMessages.id))
		.groupBy(emailMessages.id)
		.orderBy(desc(emailMessages.createdAt));
}

export async function getMessage(db: DbInstance, id: string) {
	const [message] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
	if (!message) return null;
	const recipients = await db
		.select({
			id: emailRecipients.id,
			email: emailRecipients.email,
			name: emailRecipients.name,
			studentNames: emailRecipients.studentNames,
			source: emailRecipients.source,
			firstOpenedAt: emailRecipients.firstOpenedAt,
			lastOpenedAt: emailRecipients.lastOpenedAt,
			openCount: emailRecipients.openCount
		})
		.from(emailRecipients)
		.where(eq(emailRecipients.messageId, id))
		.orderBy(desc(emailRecipients.source), emailRecipients.name, emailRecipients.email);
	return { message, recipients };
}

export async function recordOpen(db: DbInstance, token: string, now = new Date()) {
	await db
		.update(emailRecipients)
		.set({
			firstOpenedAt: sql`coalesce(${emailRecipients.firstOpenedAt}, ${now.getTime()})`,
			lastOpenedAt: now,
			openCount: sql`${emailRecipients.openCount} + 1`
		})
		.where(eq(emailRecipients.openToken, token));
}
