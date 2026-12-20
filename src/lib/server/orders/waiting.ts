import { isNull, lt, or } from "drizzle-orm";
import type { DbInstance } from "$lib/server/db";
import { orderEmails } from "$lib/server/db/schema";
import type { EmailStatus, Reading } from "$lib/orders/types";
import { getConnection } from "./gmail";
import { vendorNameKey, vendorOf } from "./store";
import { forwardedSender, matchVendorByAddress } from "./vendorMatch";

/** Emails a person has to look at. They have changed nothing yet. */
export const TO_REVIEW: string[] = ["Needs review", "Couldn’t read"] satisfies EmailStatus[];

/** These end the reason when a file couldn't be used, whatever else is doubtful. */
export const BODY_ONLY =
	"The attached PDF couldn’t be read, so these details come from the email’s text alone. Check them against the PDF.";

export const WITHOUT_FILE =
	"An attached file was too large for the app, so these details come without it. Check them against the file in Gmail.";

/** How long a sync or an admin holds an email before others may take over. */
export const CLAIM_MS = 10 * 60_000;
export const claimIsFree = (now: Date) =>
	or(isNull(orderEmails.claimedAt), lt(orderEmails.claimedAt, new Date(now.getTime() - CLAIM_MS)));

type Sent = { fromAddress: string; bodyText: string };

/** The known vendor that sent this email, or sent the message forwarded in it. */
export function senderVendor<V extends { emailSources: string }>(
	email: Sent,
	vendors: V[]
): V | null {
	const forwarded = forwardedSender(email.bodyText);
	return (
		matchVendorByAddress(email.fromAddress, vendors) ??
		(forwarded ? matchVendorByAddress(forwarded, vendors) : null)
	);
}

/** The known vendor these readings name. */
export function namedVendor<V extends { nameKey: string }>(
	readings: Reading[],
	vendors: V[]
): V | null {
	const name = readings.map(vendorOf).find(Boolean);
	return (name && vendors.find((v) => v.nameKey === vendorNameKey(name))) || null;
}

/** The sender to learn a new vendor's domain from: never the team's own. */
export async function vendorSender(db: DbInstance, email: Sent): Promise<string> {
	const address = forwardedSender(email.bodyText) ?? email.fromAddress;
	const domain = (a: string | undefined) => a?.split("@")[1]?.toLowerCase();
	const own = domain((await getConnection(db))?.email);
	return own && domain(address) === own ? "" : address;
}
