const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TIME_ZONE = "America/New_York";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
	timeZone: TIME_ZONE,
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
});

/** The America/New_York calendar day of a moment, as YYYY-MM-DD. */
export const localDate = (d: Date): string => {
	const p = Object.fromEntries(dayFormat.formatToParts(d).map((x) => [x.type, x.value]));
	return `${p.year}-${p.month}-${p.day}`;
};

/** The first moment of a New York day. Clocks there change at 2 am, so midnight always exists. */
export const startOfDay = (date: string): Date => {
	const [y, m, d] = date.split("-").map(Number);
	const summer = new Date(Date.UTC(y, m - 1, d, 4));
	return localDate(summer) === date ? summer : new Date(Date.UTC(y, m - 1, d, 5));
};

export const today = (now: Date = new Date()): string => localDate(now);

const utc = (date: string): number => {
	const [y, m, d] = date.split("-").map(Number);
	return Date.UTC(y, m - 1, d);
};

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export const daysBetween = (from: string, to: string): number =>
	Math.round((utc(to) - utc(from)) / 864e5);

export const formatCents = (c: number): string => {
	const rounded = Math.round(c);
	const body = (Math.abs(rounded) / 100).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",");
	return (rounded < 0 ? "-$" : "$") + body;
};

/** A price that may go below a cent: "$0.1234", otherwise "$13.99". */
export const formatUnitPrice = (cents: number): string => {
	const exact = Number((cents / 100).toFixed(6));
	if (Number.isInteger(Number((exact * 100).toFixed(4)))) return formatCents(cents);
	return exact.toLocaleString("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 6
	});
};

/** Dollars, typed or printed ("$5.00 USD"), to cents, which may be fractional. Null when it is not US money. */
export const parseMoney = (s: string): number | null => {
	let t = s
		.trim()
		.replace(/^(-?)US(D|(?=\s*\$))|USD$/i, "$1")
		.replace(/[\s$,]/g, "");
	let negative = false;
	if (/^\(.*\)$/.test(t)) {
		negative = true;
		t = t.slice(1, -1);
	}
	if (t.startsWith("-")) {
		negative = !negative;
		t = t.slice(1);
	}
	if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
	const cents = Number((Number(t) * 100).toPrecision(12));
	return negative ? -cents : cents;
};

/** "Dec 17", with the year added when it is not this year. */
export const shortDate = (date: string, now: string = today()): string => {
	const [y, m, d] = date.split("-").map(Number);
	const text = `${MONTHS[m - 1]} ${d}`;
	return y === Number(now.slice(0, 4)) ? text : `${text}, ${y}`;
};

/** "Mon, Dec 21" */
export const weekdayDate = (date: string, now: string = today()): string =>
	`${WEEKDAYS[new Date(utc(date)).getUTCDay()]}, ${shortDate(date, now)}`;

export const ago = (date: string, now: string): string => {
	const n = daysBetween(date, now);
	if (n < 1) return "Today";
	if (n === 1) return "Yesterday";
	if (n < 14) return `${n} days ago`;
	if (n < 60) return `${Math.round(n / 7)} weeks ago`;
	return `${Math.round(n / 30.4)} months ago`;
};

/** When the mailbox was last looked at: "Gmail checked 12 min ago". */
export const checkedText = (last: Date | null, now: Date = new Date()): string => {
	if (!last) return "Gmail not checked yet";
	const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
	const minutes = Math.floor((now.getTime() - last.getTime()) / 6e4);
	if (minutes < 1) return "Gmail checked just now";
	if (minutes < 60) return `Gmail checked ${minutes} min ago`;
	if (minutes < 60 * 24) return `Gmail checked ${plural(Math.floor(minutes / 60), "hour")}`;
	return `Gmail checked ${plural(Math.floor(minutes / (60 * 24)), "day")}`;
};

const TRACKING: Record<string, string> = {
	ups: "https://www.ups.com/track?tracknum=",
	fedex: "https://www.fedex.com/fedextrack/?trknbr=",
	usps: "https://tools.usps.com/go/TrackConfirmAction?tLabels=",
	dhl: "https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id="
};

export const trackingUrl = (carrier: string, number: string): string | null => {
	const base = TRACKING[carrier.trim().toLowerCase()];
	const n = number.trim();
	return base && n ? base + encodeURIComponent(n) : null;
};
