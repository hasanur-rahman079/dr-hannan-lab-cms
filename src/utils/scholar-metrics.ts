export interface ScholarMetrics {
	citations: number;
	hIndex: number;
	i10Index: number;
	yearly: Array<{ year: number; citations: number }>;
	updatedAt: string;
}

export const scholarPluginId = "scholar-metrics";
export const scholarSnapshotKey = (id: string) => `snapshot:${id}`;

export function getScholarAuthorId(value: unknown) {
	if (typeof value !== "string") return;
	try {
		const url = new URL(value);
		const authorId = url.searchParams.get("user");
		if (url.protocol === "https:" && !url.username && !url.password &&
			url.hostname === "scholar.google.com" && url.pathname === "/citations" &&
			authorId && /^[A-Za-z0-9_-]{1,64}$/.test(authorId)) return authorId;
	} catch {
		return;
	}
}
