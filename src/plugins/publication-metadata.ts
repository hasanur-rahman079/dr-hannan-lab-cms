import { decodeHTML } from "entities";
import { countryFromIsoCode } from "../utils/countries";
import { parseCalendarDate } from "../utils/lab-content";

export interface Citation {
	title: string;
	authors?: string;
	journal?: string;
	publication_date?: string;
	publication_year?: number;
	volume?: string;
	issue?: string;
	pages?: string;
	doi_url?: string;
	journal_url?: string;
	issn?: string;
	abstract?: string;
}

type ProviderFetch = (url: string, options: RequestInit) => Promise<Response>;

export function plainText(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	return decodeHTML(value.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() || undefined;
}

function names(values: Array<unknown>): string | undefined {
	return values.map(plainText).filter(Boolean).join(", ") || undefined;
}

export function normalizeDoi(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 1024) return;
	let doi = value.trim().replace(/^doi:\s*/i, "");
	if (/^https?:\/\//i.test(doi)) {
		try {
			const url = new URL(doi);
			if (!["doi.org", "dx.doi.org"].includes(url.hostname) || url.port || url.username || url.password) return;
			doi = decodeURIComponent(url.pathname.slice(1));
		} catch {
			return;
		}
	}
	if (/^10\.\d{4,9}\/[^\s\u0000-\u001f\u007f]+$/u.test(doi)) return doi.toLowerCase();
}

export function doiUrl(doi: string): string {
	return `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;
}

export function normalizeOrcid(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 128) return;
	const id = value.trim().replace(/^https?:\/\/orcid\.org\//i, "").replace(/\/$/, "").toUpperCase();
	if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(id)) return;
	const digits = id.replaceAll("-", "");
	const total = [...digits.slice(0, -1)].reduce((sum, digit) => (sum + Number(digit)) * 2, 0);
	const check = (12 - total % 11) % 11;
	if (digits.at(-1) === (check === 10 ? "X" : String(check))) return id;
}

export function dateFromParts([year, month, day]: Array<string | number | undefined> = []) {
	const publicationYear = Number(year);
	if (!Number.isInteger(publicationYear) || publicationYear < 1000 || publicationYear > 9999) return {};
	const date = `${publicationYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	return { publication_year: publicationYear, publication_date: parseCalendarDate(date) ? date : undefined };
}

export function landingPage(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	try {
		const url = new URL(value);
		if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !normalizeDoi(url.href)) return url.href;
	} catch {
		return;
	}
}

interface CrossrefDate {
	"date-parts"?: number[][];
}

interface CrossrefWork {
	DOI?: string;
	title?: string[];
	author?: Array<{ given?: string; family?: string; name?: string }>;
	"container-title"?: string[];
	published?: CrossrefDate;
	"published-print"?: CrossrefDate;
	"published-online"?: CrossrefDate;
	volume?: string;
	issue?: string;
	page?: string;
	"article-number"?: string;
	URL?: string;
	resource?: { primary?: { URL?: string } };
	ISSN?: string[];
	abstract?: string;
}

function fromCrossref(work: CrossrefWork, doi: string): Citation | undefined {
	const title = plainText(work.title?.[0]);
	if (!title) return;
	const dates = [work.published, work["published-print"], work["published-online"]]
		.map((date) => dateFromParts(date?.["date-parts"]?.[0]));
	return {
		title,
		authors: names(work.author?.map(({ given, family, name }) => [given, family].filter(Boolean).join(" ") || name) ?? []),
		journal: plainText(work["container-title"]?.[0]),
		...(dates.find((date) => date.publication_date) ?? dates.find((date) => date.publication_year)),
		volume: plainText(work.volume),
		issue: plainText(work.issue),
		pages: plainText(work.page) ?? plainText(work["article-number"]),
		doi_url: doiUrl(doi),
		journal_url: landingPage(work.resource?.primary?.URL) ?? landingPage(work.URL),
		issn: names([...new Set(work.ISSN ?? [])]),
		abstract: plainText(work.abstract),
	};
}

interface DataciteWork {
	titles?: Array<{ title?: string }>;
	creators?: Array<{ givenName?: string; familyName?: string; name?: string }>;
	dates?: Array<{ dateType?: string; date?: string }>;
	publicationYear?: number;
	container?: { title?: string; volume?: string; issue?: string; firstPage?: string; lastPage?: string; identifierType?: string; identifier?: string };
	url?: string;
	descriptions?: Array<{ descriptionType?: string; description?: string }>;
}

function fromDatacite(work: DataciteWork, doi: string): Citation | undefined {
	const title = plainText(work.titles?.[0]?.title);
	if (!title) return;
	const container = work.container;
	const date = work.dates?.find(({ dateType }) => dateType === "Issued")?.date;
	return {
		title,
		authors: names(work.creators?.map(({ givenName, familyName, name }) => [givenName, familyName].filter(Boolean).join(" ") || name) ?? []),
		journal: plainText(container?.title),
		...dateFromParts([work.publicationYear]),
		...(date && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date) ? dateFromParts(date.split("-")) : {}),
		volume: plainText(container?.volume),
		issue: plainText(container?.issue),
		pages: plainText([...new Set([container?.firstPage, container?.lastPage].filter(Boolean))].join("–")),
		doi_url: doiUrl(doi),
		journal_url: landingPage(work.url),
		issn: container?.identifierType === "ISSN" ? plainText(container.identifier) : undefined,
		abstract: plainText(work.descriptions?.find(({ descriptionType }) => descriptionType === "Abstract")?.description),
	};
}

export async function providerJson<T>(fetchProvider: ProviderFetch, url: string, provider: string): Promise<T | undefined> {
	let response: Response;
	try {
		response = await fetchProvider(url, {
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(12_000),
		});
		if (response.status === 404) return;
		if (response.ok) return await response.json() as T;
	} catch {
		throw new Error(`${provider} could not be reached. Try again in a moment.`);
	}
	throw new Error(`${provider} returned an error (${response.status}). Try again in a moment.`);
}

async function fetchDatacite(fetchProvider: ProviderFetch, doi: string) {
	const result = await providerJson<{ data?: { attributes?: DataciteWork } }>(
		fetchProvider, `https://api.datacite.org/dois/${encodeURIComponent(doi)}`, "DataCite",
	);
	if (result?.data?.attributes) return fromDatacite(result.data.attributes, doi);
}

export async function fetchDoi(fetchProvider: ProviderFetch, doi: string) {
	const result = await providerJson<{ message?: CrossrefWork }>(
		fetchProvider, `https://api.crossref.org/works/${encodeURIComponent(doi)}`, "Crossref",
	);
	return (result?.message && fromCrossref(result.message, doi)) ?? await fetchDatacite(fetchProvider, doi);
}

function normTitle(value: string): string {
	return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function surnameTokens(authors: unknown): Set<string> {
	if (typeof authors !== "string") return new Set();
	const tokens = authors.split(",").flatMap((person) => {
		const parts = person.trim().split(/\s+/).filter(Boolean);
		const last = parts.at(-1)?.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
		return last && last.length >= 2 ? [last] : [];
	});
	return new Set(tokens);
}

export async function searchCrossrefByTitle(
	fetchProvider: ProviderFetch,
	title: string,
	year?: unknown,
	authors?: unknown,
): Promise<Citation | undefined> {
	const cleanTitle = plainText(title);
	if (!cleanTitle || cleanTitle.length < 8) return;

	const params = new URLSearchParams({ "query.title": cleanTitle, rows: "5" });
	const result = await providerJson<{ message?: { items?: CrossrefWork[] } }>(
		fetchProvider, `https://api.crossref.org/works?${params}`, "Crossref",
	);
	const targetNorm = normTitle(cleanTitle);
	const targetMain = normTitle(cleanTitle.split(/:\s+/)[0]);
	const targetSurnames = surnameTokens(authors);
	const targetYear = typeof year === "number" && Number.isInteger(year) ? year : undefined;

	for (const work of result?.message?.items ?? []) {
		const doi = normalizeDoi(work.DOI);
		const citation = doi && fromCrossref(work, doi);
		if (!citation) continue;

		const candNorm = normTitle(citation.title);
		const candMain = normTitle(citation.title.split(/:\s+/)[0]);
		const titleMatches = candNorm === targetNorm || (targetMain.length >= 25 && candMain === targetMain);
		if (!titleMatches) continue;

		if (targetYear !== undefined && citation.publication_year !== undefined &&
			Math.abs(citation.publication_year - targetYear) > 1) continue;

		if (targetSurnames.size > 0) {
			const candSurnames = surnameTokens(citation.authors);
			if (candSurnames.size > 0 && ![...targetSurnames].some((s) => candSurnames.has(s))) continue;
		}
		return citation;
	}
}

interface OrcidValue { value?: string }
interface OrcidIds {
	"external-id"?: Array<{
		"external-id-type"?: string;
		"external-id-value"?: string;
		"external-id-relationship"?: string;
	}>;
}

interface OrcidWork {
	"put-code": number;
	"created-date"?: { value?: number };
	type: string;
	title?: { title?: OrcidValue };
	"external-ids"?: OrcidIds;
	"journal-title"?: OrcidValue;
	"publication-date"?: { year?: OrcidValue; month?: OrcidValue; day?: OrcidValue };
	contributors?: { contributor?: Array<{
		"credit-name"?: OrcidValue;
		"contributor-attributes"?: { "contributor-role"?: string | null };
	}> };
	url?: OrcidValue;
}

const publicationTypes = new Set([
	"journal-article", "conference-paper", "book", "book-chapter", "book-review",
	"dissertation-thesis", "preprint", "review", "working-paper", "report", "other",
]);

function orcidDoi(ids?: OrcidIds) {
	return ids?.["external-id"]?.flatMap((id) => {
		const doi = id["external-id-type"] === "doi" && id["external-id-relationship"] === "self"
			? normalizeDoi(id["external-id-value"]) : undefined;
		return doi ? [doi] : [];
	})[0];
}

function fromOrcid(work: OrcidWork, doi?: string): Citation | undefined {
	const title = plainText(work.title?.title?.value);
	if (!title) return;
	const date = work["publication-date"];
	return {
		title,
		journal: plainText(work["journal-title"]?.value),
		authors: names(work.contributors?.contributor
			?.filter((person) => [null, undefined, "author", "co-author"].includes(person["contributor-attributes"]?.["contributor-role"]))
			.map((person) => person["credit-name"]?.value) ?? []),
		...dateFromParts([date?.year?.value, date?.month?.value, date?.day?.value]),
		doi_url: doi ? doiUrl(doi) : undefined,
		journal_url: landingPage(work.url?.value),
	};
}

function mergeCitation(orcid: Citation, registered?: Citation): Citation {
	if (!registered) return orcid;
	return {
		...orcid,
		...Object.fromEntries(Object.entries(registered).filter(([, value]) => value !== undefined)),
		...(registered.publication_year !== undefined && registered.publication_year !== orcid.publication_year
			? { publication_date: registered.publication_date } : {}),
	};
}

export async function fetchOrcid(fetchProvider: ProviderFetch, id: string, createdSince?: number) {
	const base = `https://pub.orcid.org/v3.0/${id}/works`;
	const result = await providerJson<{ group: Array<{ "work-summary": OrcidWork[]; "external-ids"?: OrcidIds }> }>(
		fetchProvider, base, "ORCID",
	);
	if (!result) throw new Error("No public ORCID record was found for that iD.");
	if (!Array.isArray(result.group)) throw new Error("ORCID returned an unexpected response. Try again in a moment.");

	const groups = createdSince === undefined ? result.group : result.group.filter((group) => {
		// ORCID groups versions of the same work. Use its earliest recorded addition.
		const dates = (group["work-summary"] ?? []).map((work) => work["created-date"]?.value);
		const created = dates.reduce<number>((earliest, date) =>
			typeof date === "number" && Number.isFinite(date) ? Math.min(earliest, date) : earliest, Infinity);
		return Number.isFinite(created) && created >= createdSince;
	});
	const works = groups.flatMap((group) => {
		const work = group["work-summary"]?.find((entry) => publicationTypes.has(entry.type) && Number.isSafeInteger(entry["put-code"]));
		if (!work) return [];
		const doi = orcidDoi(work["external-ids"]) ?? normalizeDoi(work.url?.value) ?? orcidDoi(group["external-ids"]);
		return [{ work, doi }];
	});
	const citations: Citation[] = [];
	let sourceWarnings = 0;
	let untitled = 0;

	// ORCID returns full work details in bulk. Crossref accepts repeated DOI filters in one query.
	for (let start = 0; start < works.length; start += 40) {
		const batch = works.slice(start, start + 40);
		const dois = [...new Set(batch.flatMap(({ doi }) => doi ? [doi] : []))];
		const crossrefDois = dois.filter((doi) => !doi.includes(","));
		const search = new URLSearchParams({ filter: crossrefDois.map((doi) => `doi:${doi}`).join(","), rows: String(crossrefDois.length) });
		const [orcidResult, crossrefResult] = await Promise.allSettled([
			providerJson<{ bulk: Array<{ work?: OrcidWork }> }>(
				fetchProvider, `${base}/${batch.map(({ work }) => work["put-code"]).join(",")}`, "ORCID",
			),
			crossrefDois.length ? providerJson<{ message?: { items?: CrossrefWork[] } }>(
				fetchProvider, `https://api.crossref.org/works?${search}`, "Crossref",
			) : undefined,
		]);
		const details = new Map<number, OrcidWork>();
		if (orcidResult.status === "fulfilled") {
			for (const { work } of orcidResult.value?.bulk ?? []) if (work) details.set(work["put-code"], work);
		}
		const registered = new Map<string, Citation>();
		if (crossrefResult.status === "fulfilled") {
			for (const work of crossrefResult.value?.message?.items ?? []) {
				const doi = normalizeDoi(work.DOI);
				const citation = doi && fromCrossref(work, doi);
				if (doi && citation) registered.set(doi, citation);
			}
			const missing = dois.filter((doi) => !registered.has(doi));
			for (let offset = 0; offset < missing.length; offset += 6) {
				await Promise.all(missing.slice(offset, offset + 6).map(async (doi) => {
					try {
						const citation = await (doi.includes(",") ? fetchDoi : fetchDatacite)(fetchProvider, doi);
						if (citation) registered.set(doi, citation);
					} catch {
						// A registry outage cannot erase a work already listed on ORCID.
					}
				}));
			}
		}
		for (const { work, doi } of batch) {
			const richer = doi ? registered.get(doi) : undefined;
			const detail = details.get(work["put-code"]);
			const citation = fromOrcid(detail ?? work, doi) ?? fromOrcid(work, doi);
			if (richer || citation) citations.push(citation ? mergeCitation(citation, richer) : richer!);
			else untitled++;
			if ((doi && !richer) || (!doi && !detail)) sourceWarnings++;
		}
	}
	return { citations, skipped: groups.length - works.length + untitled, sourceWarnings };
}

export interface OrcidEducation {
	qualification: string;
	institution?: string;
	year?: number;
}

export interface OrcidProfile {
	orcid: string;
	orcid_url: string;
	name: string;
	role?: string;
	department?: string;
	institution?: string;
	affiliation?: string;
	country?: string;
	email?: string;
	profile_url?: string;
	scholar_url?: string;
	researchgate_url?: string;
	scopus_url?: string;
	linkedin_url?: string;
	facebook_url?: string;
	bio?: string;
	summary?: string;
	research_interests?: string;
	keywords: string[];
	researcher_urls: string[];
	education: OrcidEducation[];
}

export interface OrcidCollaborator {
	orcid: string;
	name: string;
	affiliation?: string;
	country?: string;
	summary?: string;
	website_url: string;
	researcher_urls: string[];
	keywords: string[];
	role?: string;
}

interface OrcidDateValue {
	year?: OrcidValue;
	month?: OrcidValue;
	day?: OrcidValue;
}

interface OrcidAffiliation {
	"department-name"?: string;
	"role-title"?: string;
	"start-date"?: OrcidDateValue | null;
	"end-date"?: OrcidDateValue | null;
	organization?: { name?: string; address?: { country?: string } };
}

interface OrcidRecord {
	person?: {
		name?: {
			"given-names"?: OrcidValue;
			"family-name"?: OrcidValue;
			"credit-name"?: OrcidValue;
		};
		emails?: { email?: Array<{ email?: string; primary?: boolean; verified?: boolean }> };
		addresses?: { address?: Array<{ country?: OrcidValue }> };
		biography?: { content?: string };
		keywords?: { keyword?: Array<{ content?: string }> };
		"researcher-urls"?: { "researcher-url"?: Array<{ url?: OrcidValue }> };
	};
	"activities-summary"?: {
		employments?: {
			"affiliation-group"?: Array<{
				summaries?: Array<{ "employment-summary"?: OrcidAffiliation }>;
			}>;
		};
		educations?: {
			"affiliation-group"?: Array<{
				summaries?: Array<{ "education-summary"?: OrcidAffiliation }>;
			}>;
		};
	};
}

function dateSortKey(date?: OrcidDateValue | null): number {
	if (!date?.year?.value) return 0;
	const year = Number(date.year.value) || 0;
	const month = Number(date.month?.value) || 0;
	const day = Number(date.day?.value) || 0;
	return year * 10_000 + month * 100 + day;
}

function pickCurrentEmployment(employments: OrcidAffiliation[]): OrcidAffiliation | undefined {
	return [...employments].sort((a, b) => {
		const aCurrent = a["end-date"]?.year?.value ? 0 : 1;
		const bCurrent = b["end-date"]?.year?.value ? 0 : 1;
		if (aCurrent !== bCurrent) return bCurrent - aCurrent;
		const endDiff = dateSortKey(b["end-date"]) - dateSortKey(a["end-date"]);
		if (endDiff !== 0) return endDiff;
		return dateSortKey(b["start-date"]) - dateSortKey(a["start-date"]);
	})[0];
}

function summarizeBio(text: string, maxLength = 320): string {
	if (text.length <= maxLength) return text;
	const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
	let combined = "";
	for (const sentence of sentences) {
		const candidate = combined ? `${combined} ${sentence}` : sentence;
		if (candidate.length > maxLength) break;
		combined = candidate;
	}
	if (combined) return combined;
	const clipped = text.slice(0, maxLength - 1);
	const boundary = clipped.lastIndexOf(" ");
	return `${(boundary > 40 ? clipped.slice(0, boundary) : clipped).trimEnd()}…`;
}

function hostMatches(url: string, ...needles: string[]): boolean {
	try {
		const host = new URL(url).hostname.toLowerCase();
		return needles.some((needle) => host.includes(needle));
	} catch {
		return false;
	}
}

function parseEducations(record: OrcidRecord): OrcidEducation[] {
	const groups = record["activities-summary"]?.educations?.["affiliation-group"] ?? [];
	const items = groups
		.flatMap((group) => (group.summaries ?? []).flatMap((item) => item["education-summary"] ? [item["education-summary"]] : []))
		.sort((a, b) => {
			const endDiff = dateSortKey(b["end-date"]) - dateSortKey(a["end-date"]);
			return endDiff !== 0 ? endDiff : dateSortKey(b["start-date"]) - dateSortKey(a["start-date"]);
		});
	const result: OrcidEducation[] = [];
	const seen = new Set<string>();
	for (const entry of items) {
		const degree = plainText(entry["role-title"]);
		const dept = plainText(entry["department-name"]);
		const institution = plainText(entry.organization?.name);
		const qualification = degree && dept && !degree.toLowerCase().includes(dept.toLowerCase())
			? `${degree}, ${dept}`
			: (degree ?? dept);
		if (!qualification) continue;
		const yearValue = Number(entry["end-date"]?.year?.value ?? entry["start-date"]?.year?.value);
		const year = Number.isInteger(yearValue) && yearValue >= 1900 && yearValue <= 2100 ? yearValue : undefined;
		const key = `${qualification.toLowerCase()}|${(institution ?? "").toLowerCase()}|${year ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push({
			qualification,
			...(institution ? { institution } : {}),
			...(year !== undefined ? { year } : {}),
		});
	}
	return result;
}

export async function fetchOrcidProfile(fetchProvider: ProviderFetch, id: string): Promise<OrcidProfile> {
	const record = await providerJson<OrcidRecord>(
		fetchProvider, `https://pub.orcid.org/v3.0/${id}/record`, "ORCID",
	);
	if (!record) throw new Error("No public ORCID record was found for that iD.");

	const person = record.person;
	const fullName = [
		plainText(person?.name?.["given-names"]?.value),
		plainText(person?.name?.["family-name"]?.value),
	].filter(Boolean).join(" ");
	const name = plainText(person?.name?.["credit-name"]?.value) ?? (fullName || undefined);
	if (!name) throw new Error("This ORCID record has no public name visible.");

	const employments = (record["activities-summary"]?.employments?.["affiliation-group"] ?? [])
		.flatMap((group) => (group.summaries ?? []).flatMap((item) => item["employment-summary"] ? [item["employment-summary"]] : []));
	const best = pickCurrentEmployment(employments);
	const institution = plainText(best?.organization?.name);
	const department = plainText(best?.["department-name"]);
	const affiliation = department && institution && !institution.toLowerCase().includes(department.toLowerCase())
		? `${department}, ${institution}` : institution ?? department;
	const role = plainText(best?.["role-title"]);

	const email = person?.emails?.email
		?.slice()
		.sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)) || Number(Boolean(b.verified)) - Number(Boolean(a.verified)))
		.map((entry) => plainText(entry.email))
		.find((value): value is string => Boolean(value && value.includes("@")));

	const keywords = [...new Set(
		(person?.keywords?.keyword ?? []).map((item) => plainText(item.content)).filter((value): value is string => Boolean(value)),
	)].slice(0, 8);
	const bioText = plainText(person?.biography?.content);
	const bio = bioText ? summarizeBio(bioText, 420) : undefined;
	const summary = bioText
		? summarizeBio(bioText, 320)
		: role && keywords.length
			? `${role}. Research focus: ${keywords.slice(0, 6).join(", ")}.`
			: keywords.length
				? `Research focus: ${keywords.slice(0, 6).join(", ")}.`
				: role
					? affiliation ? `${role} at ${affiliation}.` : `${role}.`
					: undefined;

	const orcid_url = `https://orcid.org/${id}`;
	const researcher_urls = [...new Set(
		(person?.["researcher-urls"]?.["researcher-url"] ?? [])
			.map((entry) => landingPage(entry.url?.value))
			.filter((value): value is string => Boolean(value) && value !== orcid_url),
	)];
	const scholar_url = researcher_urls.find((url) => hostMatches(url, "scholar.google."));
	const researchgate_url = researcher_urls.find((url) => hostMatches(url, "researchgate.net"));
	const scopus_url = researcher_urls.find((url) => hostMatches(url, "scopus.com"));
	const linkedin_url = researcher_urls.find((url) => hostMatches(url, "linkedin.com"));
	const facebook_url = researcher_urls.find((url) => hostMatches(url, "facebook.com", "fb.com"));
	const profile_url = researcher_urls.find((url) =>
		!hostMatches(url, "scholar.google.", "researchgate.net", "scopus.com", "linkedin.com", "facebook.com", "fb.com"),
	);
	const country = countryFromIsoCode(best?.organization?.address?.country)
		?? countryFromIsoCode(person?.addresses?.address?.[0]?.country?.value);

	return {
		orcid: id,
		orcid_url,
		name,
		role,
		department,
		institution,
		affiliation,
		country,
		email,
		profile_url,
		scholar_url,
		researchgate_url,
		scopus_url,
		linkedin_url,
		facebook_url,
		bio,
		summary,
		research_interests: keywords.length ? keywords.join(", ") : undefined,
		keywords,
		researcher_urls: researcher_urls.slice(0, 4),
		education: parseEducations(record),
	};
}

export async function fetchOrcidCollaborator(fetchProvider: ProviderFetch, id: string): Promise<OrcidCollaborator> {
	const profile = await fetchOrcidProfile(fetchProvider, id);
	return {
		orcid: profile.orcid,
		name: profile.name,
		affiliation: profile.affiliation,
		country: profile.country,
		summary: profile.summary,
		website_url: profile.orcid_url,
		researcher_urls: profile.researcher_urls,
		keywords: profile.keywords.slice(0, 6),
		role: profile.role,
	};
}
