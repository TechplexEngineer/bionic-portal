export function isEmail(value: string): boolean {
	return value.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value);
}

/** Splits a typed or stored list of addresses, lower-cased and without repeats. */
export function splitAddresses(value: string | null | undefined): string[] {
	const found = (value ?? "").split(/[\s,;]+/).map((address) => address.toLowerCase());
	return [...new Set(found.filter(Boolean))];
}
