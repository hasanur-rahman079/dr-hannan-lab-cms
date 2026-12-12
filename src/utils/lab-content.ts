export function inDisplayOrder<T extends { data: { display_order?: number } }>(entries: T[]) {
	return entries.toSorted((a, b) =>
		(a.data.display_order ?? Infinity) - (b.data.display_order ?? Infinity)
	);
}

export function researchDetailHref(kind: "areas" | "projects", slug: string | null) {
	return slug ? `/research/${kind}/${encodeURIComponent(slug)}` : undefined;
}

export function newsDetailHref(slug: string | null) {
	return slug ? `/news/${encodeURIComponent(slug)}` : undefined;
}

export function projectMetadata(project: {
	project_status?: string;
	start_year?: number;
	end_year?: number;
}) {
	const { project_status, start_year, end_year } = project;
	const years = start_year && end_year && start_year !== end_year
		? `${start_year}–${end_year}`
		: start_year ?? end_year;
	return [project_status, years].filter(Boolean).join(" · ");
}

const newsDateFormatter = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

export function newsDate(data: { published_on?: string; publishedAt: Date | null; createdAt: Date }) {
	const reported = data.published_on?.trim();
	const parsed = reported && /^\d{4}-\d{2}-\d{2}$/.test(reported)
		? new Date(`${reported}T00:00:00Z`)
		: undefined;
	const matches = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === reported;
	const date = matches ? parsed : new Date(data.publishedAt ?? data.createdAt);
	const useFormattedDate = matches || !reported;

	return {
		timestamp: date.getTime(),
		dateTime: useFormattedDate ? date.toISOString().slice(0, 10) : undefined,
		dateLabel: useFormattedDate ? newsDateFormatter.format(date) : reported,
	};
}
