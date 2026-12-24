const dateTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/New_York",
	dateStyle: "medium",
	timeStyle: "short"
});

/** Team time on the server and in the browser, so the two always match. */
export function formatDateTime(date: Date): string {
	return dateTime.format(date);
}

export function people(count: number): string {
	return count === 1 ? "1 person" : `${count} people`;
}
