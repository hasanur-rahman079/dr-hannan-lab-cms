import type { Block, BlockResponse } from "@emdash-cms/blocks";
import type { ContentAccess } from "emdash";
import { fetchPubmed, parsePubmedIds } from "./publication-batch-sources";
import { fetchDoi, normalizeDoi, plainText, searchCrossrefByTitle } from "./publication-metadata";
import type { Citation } from "./publication-metadata";

type ProviderFetch = (url: string, options: RequestInit) => Promise<Response>;
type PublicationItem = Awaited<ReturnType<ContentAccess["list"]>>["items"][number];

const batchSize = 15;
const concurrency = 3;
const enrichableStringFields = [
	"authors",
	"journal",
	"volume",
	"issue",
	"pages",
	"issn",
	"journal_url",
	"abstract",
] as const;

export const enrichCheckedKey = "enrich-checked-v1";

function isBlank(value: unknown): boolean {
	return value == null || (typeof value === "string" && value.trim() === "");
}

function itemStateTag(item: PublicationItem): "with-doi" | "no-doi" {
	return normalizeDoi(item.data.doi_url) ? "with-doi" : "no-doi";
}

function needsEnrichment(item: PublicationItem): boolean {
	const data = item.data;
	const hasDoi = Boolean(normalizeDoi(data.doi_url));
	const hasTitle = Boolean(plainText(data.title));
	if (!hasDoi) return hasTitle;
	if (!plainText(data.abstract)) return true;
	return isBlank(data.volume) || isBlank(data.issue) || isBlank(data.pages) || isBlank(data.issn) || isBlank(data.journal_url) || isBlank(data.publication_date);
}

export function scanPublications(items: PublicationItem[], checkedMap: Record<string, string>) {
	let missingDoi = 0;
	let missingAbstract = 0;
	const queued: PublicationItem[] = [];
	const candidates: PublicationItem[] = [];

	for (const item of items) {
		const hasDoi = Boolean(normalizeDoi(item.data.doi_url));
		const hasAbstract = Boolean(plainText(item.data.abstract));
		if (!hasDoi) missingDoi++;
		if (!hasAbstract) missingAbstract++;
		if (!needsEnrichment(item)) continue;
		candidates.push(item);
		if (checkedMap[item.id] !== itemStateTag(item)) queued.push(item);
	}

	// Prioritize publications missing a DOI first, then missing abstracts.
	queued.sort((a, b) => {
		const aScore = (normalizeDoi(a.data.doi_url) ? 2 : 0) + (plainText(a.data.abstract) ? 1 : 0);
		const bScore = (normalizeDoi(b.data.doi_url) ? 2 : 0) + (plainText(b.data.abstract) ? 1 : 0);
		return aScore - bScore;
	});

	return {
		total: items.length,
		missingDoi,
		missingAbstract,
		candidatesCount: candidates.length,
		queued,
	};
}

function buildBackfillPatch(
	existing: Record<string, unknown>,
	citation: Citation,
	seenDois: Set<string>,
): { patch: Record<string, unknown>; duplicateDoi: boolean; addedDoi: boolean; addedAbstract: boolean } {
	const patch: Record<string, unknown> = {};
	let duplicateDoi = false;
	let addedDoi = false;
	let addedAbstract = false;

	const existingDoi = normalizeDoi(existing.doi_url);
	const matchedDoi = normalizeDoi(citation.doi_url);
	if (!existingDoi && matchedDoi && citation.doi_url) {
		if (seenDois.has(matchedDoi)) {
			duplicateDoi = true;
		} else {
			patch.doi_url = citation.doi_url;
			seenDois.add(matchedDoi);
			addedDoi = true;
		}
	}

	for (const field of enrichableStringFields) {
		const candidate = citation[field];
		if (isBlank(existing[field]) && typeof candidate === "string" && candidate.trim()) {
			patch[field] = candidate;
			if (field === "abstract") addedAbstract = true;
		}
	}

	if (isBlank(existing.publication_date) && citation.publication_date) {
		patch.publication_date = citation.publication_date;
	}
	if (existing.publication_year == null && citation.publication_year != null) {
		patch.publication_year = citation.publication_year;
	}

	return { patch, duplicateDoi, addedDoi, addedAbstract };
}

async function lookupMissingCitation(fetchProvider: ProviderFetch, item: PublicationItem): Promise<Citation | undefined> {
	const existingDoi = normalizeDoi(item.data.doi_url);
	if (existingDoi) {
		const citation = await fetchDoi(fetchProvider, existingDoi);
		if (citation && !citation.abstract) {
			const pmid = parsePubmedIds(item.data.journal_url)[0];
			if (pmid) {
				try {
					const pubmed = await fetchPubmed(fetchProvider, [pmid]);
					if (pubmed.citations[0]?.abstract) citation.abstract = pubmed.citations[0].abstract;
				} catch {
					// Crossref/DataCite fields are still valid even if PubMed is unreachable.
				}
			}
		}
		return citation;
	}

	if (typeof item.data.title !== "string") return;
	return searchCrossrefByTitle(fetchProvider, item.data.title, item.data.publication_year, item.data.authors);
}

export async function enrichPublicationBatch(
	content: ContentAccess & { update: NonNullable<ContentAccess["update"]> },
	fetchProvider: ProviderFetch,
	items: PublicationItem[],
	checkedMap: Record<string, string>,
) {
	const seenDois = new Set(
		items.map((item) => normalizeDoi(item.data.doi_url)).filter((doi): doi is string => Boolean(doi)),
	);
	const nextChecked = { ...checkedMap };
	const scan = scanPublications(items, nextChecked);
	const batch = scan.queued.slice(0, batchSize);

	const lookups: Array<{ item: PublicationItem; citation?: Citation; errored: boolean }> = [];
	for (let offset = 0; offset < batch.length; offset += concurrency) {
		const slice = batch.slice(offset, offset + concurrency);
		const settled = await Promise.allSettled(slice.map((item) => lookupMissingCitation(fetchProvider, item)));
		settled.forEach((outcome, index) => {
			const item = slice[index];
			if (outcome.status === "fulfilled") {
				lookups.push({ item, citation: outcome.value, errored: false });
			} else {
				lookups.push({ item, errored: true });
			}
		});
	}

	let updated = 0;
	let doisAdded = 0;
	let abstractsAdded = 0;
	let duplicateDois = 0;
	let skipped = 0;
	let failed = 0;
	const updatedTitles: string[] = [];

	for (const { item, citation, errored } of lookups) {
		if (errored) {
			failed++;
			continue;
		}
		if (!citation) {
			nextChecked[item.id] = itemStateTag(item);
			skipped++;
			continue;
		}

		const { patch, duplicateDoi, addedDoi, addedAbstract } = buildBackfillPatch(item.data, citation, seenDois);
		if (duplicateDoi) duplicateDois++;
		if (Object.keys(patch).length === 0) {
			nextChecked[item.id] = itemStateTag(item);
			skipped++;
			continue;
		}

		try {
			await content.update("publications", item.id, { ...item.data, ...patch });
			updated++;
			if (addedDoi) doisAdded++;
			if (addedAbstract) abstractsAdded++;
			if (updatedTitles.length < 6 && typeof item.data.title === "string") updatedTitles.push(item.data.title);
			// Re-evaluate state cleanly: mark checked if all key fields are now present or this was a full DOI lookup.
			const updatedItem = { ...item, data: { ...item.data, ...patch } };
			if (!needsEnrichment(updatedItem) || itemStateTag(updatedItem) === "with-doi") {
				nextChecked[item.id] = itemStateTag(updatedItem);
			}
		} catch {
			failed++;
		}
	}

	return {
		updated,
		doisAdded,
		abstractsAdded,
		duplicateDois,
		skipped,
		failed,
		remaining: Math.max(0, scan.queued.length - batch.length),
		updatedTitles,
		checkedMap: nextChecked,
	};
}

export function enrichScreen(
	scan: ReturnType<typeof scanPublications>,
	checkedCount: number,
	result: Block[] = [],
	toast?: BlockResponse["toast"],
): BlockResponse {
	const blocks: Block[] = [
		{
			type: "context",
			block_id: "enrich-help",
			text: "Finds missing DOIs by exact title, year, and author match, then fills blank abstracts, volume, issue, pages, and ISSNs. Existing fields are never overwritten.",
		},
		{
			type: "stats",
			block_id: "enrich-stats",
			items: [
				{ label: "Total publications", value: String(scan.total) },
				{ label: "Missing DOI", value: String(scan.missingDoi) },
				{ label: "Missing abstract", value: String(scan.missingAbstract) },
			],
		},
		...result,
	];

	if (scan.queued.length > 0) {
		blocks.push({
			type: "form",
			block_id: "enrich-form",
			fields: [],
			submit: {
				action_id: "enrich",
				label: `Enrich next ${Math.min(batchSize, scan.queued.length)} of ${scan.queued.length} queued`,
			},
		});
	} else if (scan.candidatesCount > 0 && checkedCount > 0) {
		blocks.push({
			type: "context",
			text: "All publications with missing fields have already been checked in this scan. Some records may not list an abstract or matching DOI upstream.",
		});
	} else {
		blocks.push({
			type: "context",
			text: "All existing publications already have a DOI and abstract.",
		});
	}

	if (checkedCount > 0) {
		blocks.push({
			type: "actions",
			elements: [{ type: "button", action_id: "enrich-reset", label: "Reset scan history" }],
		});
	}

	return { toast, blocks };
}
