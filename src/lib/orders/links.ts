export const WCP = "West Coast Products";

export const SHOPS: Record<string, string> = {
	"wcproducts.com": WCP,
	"andymark.com": "AndyMark",
	"revrobotics.com": "REV Robotics",
	"mcmaster.com": "McMaster-Carr",
	"amazon.com": "Amazon",
	"digikey.com": "DigiKey",
	"ctr-electronics.com": "CTR Electronics"
};

/** A pasted web link (http or https only), or null for ordinary text. */
export const readLink = (text: string): { url: string; vendor: string; name: string } | null => {
	const s = text.trim();
	if (!/^(https?:\/\/\S+|(www\.)?([a-z0-9-]+\.)+[a-z]{2,}\/\S*)$/i.test(s)) return null;
	try {
		const u = new URL(/^https?:/i.test(s) ? s : "https://" + s);
		if (u.protocol !== "http:" && u.protocol !== "https:") return null;
		const host = u.hostname.replace(/^www\./, "");
		const shop = Object.keys(SHOPS).find((k) => host === k || host.endsWith("." + k));
		const vendor = shop ? SHOPS[shop] : host;
		const slug = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "")
			.replace(/[-_+]+/g, " ")
			.trim();
		return { url: u.href, vendor, name: slug || "Item from " + vendor };
	} catch {
		return null;
	}
};
