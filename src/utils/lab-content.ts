export function inDisplayOrder<T extends { data: { display_order?: number } }>(entries: T[]) {
	return entries.toSorted((a, b) =>
		(a.data.display_order ?? Infinity) - (b.data.display_order ?? Infinity)
	);
}

/** Check whether a lab member entry represents an alumnus. */
export function isAlumniMember(member: { member_status?: string }) {
	return member.member_status?.trim().toLowerCase() === "alumni";
}

/** Treat unset member_status as active so legacy member records stay visible. */
export function isActiveMember(member: { member_status?: string }) {
	return !isAlumniMember(member);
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

const calendarDateFormatter = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

export function parseCalendarDate(value: unknown) {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
	const date = new Date(`${value}T00:00:00Z`);
	if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return date;
}

export function formatCalendarDate(value: unknown) {
	const date = parseCalendarDate(value);
	return date && calendarDateFormatter.format(date);
}

export function newsDate(data: { published_on?: string; publishedAt: Date | null; createdAt: Date }) {
	const reported = data.published_on?.trim();
	const parsed = parseCalendarDate(reported);
	const date = parsed ?? new Date(data.publishedAt ?? data.createdAt);
	const useFormattedDate = parsed || !reported;

	return {
		timestamp: date.getTime(),
		dateTime: useFormattedDate ? date.toISOString().slice(0, 10) : undefined,
		dateLabel: useFormattedDate ? calendarDateFormatter.format(date) : reported,
	};
}
