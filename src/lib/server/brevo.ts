export async function sendMagicLink(email: string, url: string, apiKey: string) {
	const escapedUrl = url
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
	return sendEmail(
		[{ email }],
		"Sign in to Bionic Portal",
		`<p>Use the link below to sign in to Bionic Portal.</p><p><a href="${escapedUrl}">Sign in to Bionic Portal</a></p><p>This link expires in 15 minutes and can only be used once.</p><p>If you did not request this email, you can ignore it.</p>`,
		apiKey,
		{ name: "Team 4909 No Reply", email: "no-reply@team4909.org" }
	);
}

export async function sendParentFormInvite(
	email: string,
	studentName: string,
	eventName: string,
	url: string,
	apiKey: string
) {
	const escapeHtml = (value: string) =>
		value
			.replace(/&/g, "&amp;")
			.replace(/"/g, "&quot;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;");
	return sendEmail(
		[{ email }],
		`Parent signature needed for ${studentName}`,
		`<p>${escapeHtml(studentName)} has completed their part of a form for ${escapeHtml(eventName)}.</p><p>Please sign in to Bionic Portal to complete the parent signature.</p><p><a href="${escapeHtml(url)}">Review and sign the form</a></p><p>This invitation expires in 7 days.</p>`,
		apiKey,
		{ name: "Team 4909 No Reply", email: "no-reply@team4909.org" }
	);
}

type Sender = { name: string; email: string };

export async function sendEmail(
	to: { email: string; name?: string }[],
	subject: string,
	htmlContent: string,
	apiKey: string,
	sender: Sender = { name: "Bionic Portal", email: "no-reply@team4909.org" }
) {
	return postEmail({ sender, to, subject, htmlContent }, apiKey, 10000);
}

export const MAX_BATCH_RECIPIENTS = 1000;

/**
 * Sends one message to many people in a single call, each getting their own copy. `{{params.x}}`
 * in the HTML is filled in from that person's `params`. Brevo takes or refuses the whole batch.
 */
export async function sendBatchEmail(
	recipients: { email: string; name?: string; params: Record<string, string> }[],
	subject: string,
	htmlContent: string,
	apiKey: string,
	sender: Sender
) {
	const messageVersions = recipients.map(({ params, ...to }) => ({ to: [to], params }));
	return postEmail({ sender, subject, htmlContent, messageVersions }, apiKey, 25000);
}

/** Brevo answered and refused, so nothing was sent. Any other error leaves that unknown. */
export class EmailRejectedError extends Error {}

async function postEmail(body: object, apiKey: string, timeout: number) {
	if (!apiKey.trim()) throw new Error("BREVO_API_KEY is required");
	const response = await fetch("https://api.brevo.com/v3/smtp/email", {
		method: "POST",
		headers: {
			accept: "application/json",
			"api-key": apiKey,
			"content-type": "application/json"
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(timeout)
	});
	// Provider responses may contain recipient details; do not include them in errors.
	if (response.status >= 400 && response.status < 500) {
		throw new EmailRejectedError(`Email delivery failed (${response.status})`);
	}
	if (!response.ok) throw new Error(`Email delivery failed (${response.status})`);
	return response.json();
}
