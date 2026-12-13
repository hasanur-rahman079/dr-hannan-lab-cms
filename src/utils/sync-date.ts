const bangladeshDateTime = new Intl.DateTimeFormat("en", {
	dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka",
});

export function formatSyncDate(timestamp: string) {
	return bangladeshDateTime.format(new Date(timestamp));
}
