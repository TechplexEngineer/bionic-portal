/** Splits a vendor's "Emails come from" text into lowercase addresses and domains. */
export const parseSources = (text: string): string[] =>
	text
		.split(/[\s,;]+/)
		.map((s) =>
			s
				.replace(/^[<"']+|[>"']+$/g, "")
				.replace(/^@/, "")
				.toLowerCase()
		)
		.filter(Boolean);

/** The bare address out of `Name <a@b.com>` or `a@b.com`, lowercase. Null when there is none. */
export const bareAddress = (text: string): string | null => {
	// Brackets win: a display name can hold an address too.
	const inner = text.match(/<([^<>]*@[^<>]*)>/)?.[1] ?? text;
	const m = inner.match(/([^\s<>"',;()]+@[^\s<>"',;()]+)/);
	if (!m) return null;
	const addr = m[1].toLowerCase().replace(/[.]+$/, "");
	return addr.split("@").length === 2 ? addr : null;
};

/**
 * The vendor whose sources match this sender: a full address matches exactly, a domain matches itself and
 * its subdomains (never a longer name such as notandymark.com). A full address beats a domain, and a longer
 * domain beats a shorter one, whatever the vendor order.
 */
export const matchVendorByAddress = <V extends { emailSources: string }>(
	address: string,
	vendors: V[]
): V | null => {
	const addr = bareAddress(address);
	if (!addr) return null;
	const domain = addr.slice(addr.lastIndexOf("@") + 1);
	let byDomain: V | null = null;
	let best = 0;
	for (const vendor of vendors) {
		for (const source of parseSources(vendor.emailSources)) {
			if (source.includes("@")) {
				if (source === addr) return vendor;
			} else if (source.length > best && (domain === source || domain.endsWith(`.${source}`))) {
				byDomain = vendor;
				best = source.length;
			}
		}
	}
	return byDomain;
};

const FORWARD_MARK =
	/^[>\s]*(-{2,}\s*(forwarded message|original message)|begin forwarded message)/i;

/** The sender named by the first `From:` line after a "Forwarded message" marker, or null. */
export const forwardedSender = (bodyText: string): string | null => {
	let inForward = false;
	for (const line of bodyText.split(/\r?\n/)) {
		if (FORWARD_MARK.test(line)) {
			inForward = true;
			continue;
		}
		if (!inForward) continue;
		const m = line.match(/^[>\s]*From:\s*(.*)$/i);
		if (m) return bareAddress(m[1]);
	}
	return null;
};
