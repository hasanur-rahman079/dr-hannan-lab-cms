import { getTermsForEntries } from "emdash";
import type { LabMember, Post, ResearchProject } from "../../emdash-env";

export type FundingBodyItem = NonNullable<ResearchProject["funding_bodies"]>[number];

export const ROLE_CATEGORIES = [
	"Principal Investigator",
	"Faculty",
	"Postdoctoral Researcher",
	"PhD Student",
	"MS Student",
	"Undergraduate Student",
	"Research Assistant",
	"Teaching Assistant",
	"Visiting Researcher",
	"Lab Staff",
] as const;

export function memberProfileLink(
	member: Pick<
		LabMember,
		"profile_url" | "orcid_url" | "scholar_url" | "researchgate_url" | "scopus_url" | "linkedin_url" | "facebook_url"
	>,
): string | undefined {
	return member.profile_url
		|| member.orcid_url
		|| member.scholar_url
		|| member.researchgate_url
		|| member.scopus_url
		|| member.linkedin_url
		|| member.facebook_url;
}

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

/** Resolve the member's current country (prefers alumni current_country when present). */
export function memberCurrentCountry(
	member: Pick<LabMember, "member_status" | "country" | "current_country">,
): string | undefined {
	if (isAlumniMember(member)) return member.current_country?.trim() || member.country?.trim() || undefined;
	return member.country?.trim() || undefined;
}

/** Format an alumni member's current role/location without mixing in old home lab institution. */
export function alumniAffiliation(
	member: Pick<LabMember, "member_status" | "current_position" | "current_institution" | "current_country" | "institution" | "country">,
): string | undefined {
	const country = memberCurrentCountry(member);
	if (member.current_position?.trim() || member.current_institution?.trim()) {
		return [member.current_position?.trim(), member.current_institution?.trim(), country].filter(Boolean).join(" · ") || undefined;
	}
	return [member.institution?.trim(), country].filter(Boolean).join(" · ") || undefined;
}

export function isMemberAbroad(
	member: Pick<LabMember, "member_status" | "country" | "current_country">,
	homeCountry?: string,
): boolean {
	const current = memberCurrentCountry(member);
	return Boolean(homeCountry && current && current !== homeCountry);
}

export function researchDetailHref(kind: "areas" | "projects", slug: string | null) {
	return slug ? `/research/${kind}/${encodeURIComponent(slug)}` : undefined;
}

export function postDetailHref(slug: string | null, id?: string) {
	const target = slug || id;
	return target ? `/posts/${encodeURIComponent(target)}` : undefined;
}

export function pageHref(slug: string | null) {
	return slug ? `/${encodeURIComponent(slug)}` : undefined;
}

/** Include published pages in the header More menu unless explicitly unchecked. */
export function isNavPage(page: { show_in_nav?: boolean | number | null }) {
	return page.show_in_nav !== false && page.show_in_nav !== 0;
}

/** Batch-load category and tag terms for post listings and sort newest-first. */
export async function buildPostFeedItems(entries: { data: Post }[]) {
	const ids = entries.map(({ data }) => data.id);
	const [categoriesByEntry, tagsByEntry] = ids.length > 0
		? await Promise.all([
			getTermsForEntries("posts", ids, "category"),
			getTermsForEntries("posts", ids, "tag"),
		])
		: [new Map(), new Map()];
	return entries
		.map(({ data }) => ({
			data,
			href: postDetailHref(data.slug, data.id),
			categories: categoriesByEntry.get(data.id) ?? [],
			tags: tagsByEntry.get(data.id) ?? [],
			...postDate(data),
		}))
		.toSorted((a, b) => b.timestamp - a.timestamp);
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

/** Expose grant amount only when the project editor explicitly enables public display. */
export function visibleFundingAmount(body: Pick<FundingBodyItem, "amount" | "show_amount">): string | undefined {
	if (body.show_amount !== true) return;
	const value = typeof body.amount === "string" ? body.amount.trim() : "";
	return value || undefined;
}

export function fundingBodySummary(project: {
	grant_title?: string;
	funding_bodies?: FundingBodyItem[];
}): string | undefined {
	const names = (project.funding_bodies ?? [])
		.map((body) => body?.name?.trim())
		.filter((name): name is string => Boolean(name));
	if (names.length > 0) return `Funded by ${names.join(", ")}`;
	const grant = project.grant_title?.trim();
	return grant ? `Grant: ${grant}` : undefined;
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

export function postDate(data: { publishedAt: Date | null; createdAt: Date }) {
	const date = new Date(data.publishedAt ?? data.createdAt);

	return {
		timestamp: date.getTime(),
		dateTime: date.toISOString().slice(0, 10),
		dateLabel: calendarDateFormatter.format(date),
	};
}
