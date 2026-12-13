import type { Block, BlockResponse } from "@emdash-cms/blocks";
import { ContentSaveRejectedError, definePlugin, definePluginRoute, OptionsRepository } from "emdash";
import type { ContentAccess, PluginContext } from "emdash";
import { getDb } from "emdash/runtime";
import { parseCalendarDate } from "../utils/lab-content";
import { findPrincipalInvestigator } from "../utils/principal-investigator";
import { formatSyncDate } from "../utils/sync-date";
import { fetchPubmed, parseBibtex, parsePubmedIds } from "./publication-batch-sources";
import { enrichCheckedKey, enrichPublicationBatch, enrichScreen, scanPublications } from "./publication-enrich";
import { fetchDoi, fetchOrcid, normalizeDoi, normalizeOrcid } from "./publication-metadata";
import type { Citation } from "./publication-metadata";

const collection = "publications";
const page = "/import";
const lastManualImportKey = "last-success";
export const nightlyOrcidPluginId = "nightly-orcid-import";
export const lastNightlySyncKey = (orcid: string) => `last-success:${orcid}`;
const extraFields = ["publication_date", "volume", "issue", "pages", "journal_url", "serial_number", "issn"];
type PublicationItem = Awaited<ReturnType<ContentAccess["list"]>>["items"][number];

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function titleKey(value: unknown) {
	return typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") : "";
}

function sameCitation(a: Record<string, unknown>, b: Record<string, unknown>) {
	const aDoi = normalizeDoi(a.doi_url);
	const bDoi = normalizeDoi(b.doi_url);
	if (aDoi && bDoi) return aDoi === bDoi;
	const aTitle = titleKey(a.title);
	return Boolean(aTitle && aTitle === titleKey(b.title) &&
		(!a.publication_year || !b.publication_year || a.publication_year === b.publication_year));
}

async function* listPublications(content: ContentAccess) {
	let cursor: string | undefined;
	do {
		const page = await content.list(collection, { limit: 100, cursor });
		yield* page.items;
		cursor = page.cursor;
	} while (cursor);
}

async function duplicateWarning(content: ContentAccess, fields: Record<string, unknown>, id?: string) {
	const doi = normalizeDoi(fields.doi_url);
	const serial = fields.serial_number;
	if (!doi && serial == null) return;
	for await (const item of listPublications(content)) {
		if (item.id === id) continue;
		const title = typeof item.data.title === "string" ? ` “${item.data.title}”` : " another publication";
		if (doi && doi === normalizeDoi(item.data.doi_url)) return `This DOI is already used by${title}.`;
		if (serial != null && serial === item.data.serial_number)
			return `Serial number ${serial} is already used by${title}. Choose another number.`;
	}
}

// The standalone server has one writer for publication imports. Recheck the CMS
// after metadata lookup so overlapping imports and retries see earlier drafts.
let importQueue = Promise.resolve();
export function saveDrafts(content: ContentAccess, citations: Citation[]) {
	const create = content.create?.bind(content);
	if (!create) throw new Error("Publication importer cannot create drafts.");
	const write = importQueue.then(async () => {
		const existing = await Array.fromAsync(listPublications(content));
		const added: PublicationItem[] = [];
		const duplicates: PublicationItem[] = [];
		let serial = existing.reduce((next, item) => typeof item.data.serial_number === "number"
			? Math.max(next, item.data.serial_number) : next, 0);
		let failed = 0;
		for (const citation of citations.toSorted((a, b) =>
			(a.publication_date ?? String(a.publication_year ?? 0)).localeCompare(b.publication_date ?? String(b.publication_year ?? 0))
		)) {
			const fields = { ...citation };
			const duplicate = existing.find((item) => sameCitation(fields, item.data));
			if (duplicate) {
				duplicates.push(duplicate);
				continue;
			}
			try {
				const item = await create(collection, { ...fields, serial_number: serial + 1 });
				added.push(item);
				existing.push(item);
				serial++;
			} catch (err) {
				console.error("Publication draft could not be saved", err instanceof Error ? err.message : err);
				failed++;
			}
		}
		return { added, duplicates, failed };
	});
	importQueue = write.then(() => undefined, () => undefined);
	return write;
}

export async function hasPublicationSchema(schema: NonNullable<PluginContext["schema"]>) {
	const definition = await schema.getCollection(collection);
	return !!definition && extraFields.every((slug) => definition.fields.some((field) => field.slug === slug));
}

export async function getProfileOrcid(content: ContentAccess, schema: NonNullable<PluginContext["schema"]>) {
	const professor = await findPrincipalInvestigator(content, schema);
	return normalizeOrcid(professor?.data.orcid_url);
}

const tabIndex: Record<"orcid" | "doi" | "pubmed" | "bibtex", number> = {
	orcid: 0,
	doi: 1,
	pubmed: 2,
	bibtex: 3,
};

function importScreen(
	defaultOrcid: string,
	sync: { manual: string | null; nightly: string | null; configuredOrcid: string },
	result: Block[] = [],
	activeTab = 0,
): BlockResponse {
	const feedback = result.find((block) => block.type === "banner");
	return {
		toast: feedback?.title ? {
			message: feedback.title,
			type: feedback.variant === "error" ? "error" : feedback.variant === "alert" ? "info" : "success",
		} : undefined,
		blocks: [
			{ type: "context", block_id: "import-help", text: "Manual imports are saved as drafts for review in Publications." },
			{
				type: "fields", block_id: "import-status", fields: [
					{ label: "Last nightly ORCID sync", value: sync.nightly
						? `${formatSyncDate(sync.nightly)} (Bangladesh time)`
						: sync.configuredOrcid ? "Not synced yet" : "Add the principal investigator’s ORCID iD" },
					{ label: "Last manual import", value: sync.manual
						? `${formatSyncDate(sync.manual)} (Bangladesh time)`
						: "No imports yet" },
				],
			},
			...result,
			{
				type: "tab",
				block_id: "import-methods",
				default_tab: activeTab,
				panels: [
					{
						label: "ORCID",
						blocks: [
							{ type: "header", text: "Import from ORCID" },
							{ type: "context", text: "Import a bibliography and skip existing records." },
							{
								type: "form", block_id: "orcid-form",
								fields: [{ type: "text_input", action_id: "identifier", label: "ORCID iD or profile URL", initial_value: defaultOrcid, placeholder: "0000-0000-0000-0000" }],
								submit: { action_id: "orcid", label: "Import drafts" },
							},
						],
					},
					{
						label: "DOI",
						blocks: [
							{ type: "header", text: "Import by DOI" },
							{ type: "context", text: "Look up the citation for one publication." },
							{
								type: "form", block_id: "doi-form",
								fields: [{ type: "text_input", action_id: "identifier", label: "DOI or DOI URL", placeholder: "10.1234/example" }],
								submit: { action_id: "doi", label: "Create draft" },
							},
						],
					},
					{
						label: "PubMed",
						blocks: [
							{ type: "header", text: "Import from PubMed" },
							{ type: "context", text: "Enter one or more PMIDs or PubMed URLs (comma- or line-separated, up to 50)." },
							{
								type: "form", block_id: "pubmed-form",
								fields: [{ type: "text_input", action_id: "identifier", label: "PubMed IDs or URLs", multiline: true, placeholder: "35486828\nhttps://pubmed.ncbi.nlm.nih.gov/35486828/" }],
								submit: { action_id: "pubmed", label: "Import drafts" },
							},
						],
					},
					{
						label: "BibTeX",
						blocks: [
							{ type: "header", text: "Import BibTeX" },
							{ type: "context", text: "Paste BibTeX entries exported from Google Scholar, Zotero, Mendeley, or EndNote." },
							{
								type: "form", block_id: "bibtex-form",
								fields: [{ type: "text_input", action_id: "identifier", label: "BibTeX entries", multiline: true, placeholder: "@article{key2025,\n  title={...},\n  author={...},\n  journal={...},\n  year={2025}\n}" }],
								submit: { action_id: "bibtex", label: "Import drafts" },
							},
						],
					},
				],
			},
		],
	};
}

export function createPlugin() {
	return definePlugin({
		id: "publication-import",
		version: "1.0.0",
		displayName: "Publication import",
		capabilities: ["content:write", "network:request", "schema:read", "hooks.content-policy:register"],
		allowedHosts: ["api.crossref.org", "api.datacite.org", "pub.orcid.org", "eutils.ncbi.nlm.nih.gov"],
		admin: {
			pages: [
				{ path: page, label: "Import publications", icon: "download" },
				{ path: "/enrich", label: "Enrich publications", icon: "sparkle" },
			],
		},
		hooks: {
			"content:beforeSave": {
				errorPolicy: "abort",
				async handler(event, ctx) {
					if (event.collection !== collection || !ctx.content) return;
					const fields = event.content;
					const date = parseCalendarDate(fields.publication_date);
					if (fields.publication_date && !date) throw new ContentSaveRejectedError("Enter a valid published date in YYYY-MM-DD format.");
					if (fields.serial_number != null &&
						(typeof fields.serial_number !== "number" || !Number.isSafeInteger(fields.serial_number) || fields.serial_number < 1)) {
						throw new ContentSaveRejectedError("Enter a positive whole number for the publication serial.");
					}
					const warning = await duplicateWarning(ctx.content, fields, event.id);
					if (warning) throw new ContentSaveRejectedError(warning);
					if (date) return { ...fields, publication_year: date.getUTCFullYear() };
				},
			},
			"content:beforePublish": {
				errorPolicy: "abort",
				async handler({ collection: type, content }, ctx) {
					if (type !== collection || !ctx.content) return;
					const warning = await duplicateWarning(ctx.content, record(content.data) ?? {}, typeof content.id === "string" ? content.id : undefined);
					if (warning) return { cancel: true, reason: warning };
				},
			},
		},
		routes: {
			admin: definePluginRoute({
				methods: ["POST"],
				permission: "content:edit_any",
				request: { body: "json", maxBytes: 512 * 1024 },
				async handler(ctx): Promise<BlockResponse> {
					const input = record(ctx.input);
					const routePage = typeof input?.page === "string" ? input.page : page;
					const action = input?.action_id;
					if (routePage === "/enrich") {
						if (!ctx.content?.update || !ctx.http || !ctx.schema) return { blocks: [] };
						if (!await hasPublicationSchema(ctx.schema)) {
							return { blocks: [{ type: "banner", variant: "error", title: "Publications needs a schema update", description: "Add the publication fields listed in the project README, then reload this page." }] };
						}
						if (input?.type === "block_action" && action === "enrich-reset") {
							await ctx.kv.delete(enrichCheckedKey);
							const allItems = await Array.fromAsync(listPublications(ctx.content));
							const scan = scanPublications(allItems, {});
							return enrichScreen(scan, 0, [{
								type: "banner",
								variant: "default",
								title: "Scan history cleared",
								description: `${scan.queued.length} publication${scan.queued.length === 1 ? "" : "s"} queued to check.`,
							}], { message: "Scan history cleared.", type: "info" });
						}

						let checkedMap = await ctx.kv.get<Record<string, string>>(enrichCheckedKey) ?? {};
						const allItems = await Array.fromAsync(listPublications(ctx.content));
						if (input?.type === "page_load") {
							return enrichScreen(scanPublications(allItems, checkedMap), Object.keys(checkedMap).length);
						}
						if (input?.type !== "form_submit" || action !== "enrich") return { blocks: [] };

						const summary = await enrichPublicationBatch(
							ctx.content as typeof ctx.content & { update: NonNullable<typeof ctx.content.update> },
							ctx.http.fetch,
							allItems,
							checkedMap,
						);
						checkedMap = summary.checkedMap;
						await ctx.kv.set(enrichCheckedKey, checkedMap);
						const refreshed = await Array.fromAsync(listPublications(ctx.content));
						const scan = scanPublications(refreshed, checkedMap);

						const counts = [
							summary.doisAdded ? `${summary.doisAdded} DOI${summary.doisAdded === 1 ? "" : "s"} matched.` : "",
							summary.abstractsAdded ? `${summary.abstractsAdded} abstract${summary.abstractsAdded === 1 ? "" : "s"} added.` : "",
							summary.skipped ? `${summary.skipped} had no new match upstream.` : "",
							summary.duplicateDois ? `${summary.duplicateDois} duplicate DOI match skipped.` : "",
							summary.remaining ? `${summary.remaining} more publication${summary.remaining === 1 ? "" : "s"} still queued.` : "",
							summary.failed ? `${summary.failed} could not be saved.` : "",
						].filter(Boolean).join(" ");
						const result: Block[] = [{
							type: "banner",
							variant: summary.failed ? "alert" : "default",
							title: `Updated ${summary.updated} publication${summary.updated === 1 ? "" : "s"}.`,
							description: counts || undefined,
						}];
						if (summary.updatedTitles.length) {
							result.push({
								type: "context",
								text: `Enriched: ${summary.updatedTitles.join(" · ")}${summary.updated > summary.updatedTitles.length ? " · …" : ""}`,
							});
						}
						return enrichScreen(scan, Object.keys(checkedMap).length, result, {
							message: `Updated ${summary.updated} publication${summary.updated === 1 ? "" : "s"}.`,
							type: summary.updated > 0 ? "success" : "info",
						});
					}

					const isImportAction = action === "doi" || action === "orcid" || action === "pubmed" || action === "bibtex";
					if (!ctx.content?.create || !ctx.http || !ctx.schema ||
						(input?.type !== "page_load" && (input?.type !== "form_submit" || !isImportAction))) {
						return { blocks: [] };
					}

					if (!await hasPublicationSchema(ctx.schema)) {
						return { blocks: [{ type: "banner", variant: "error", title: "Publications needs a schema update", description: "Add the publication fields listed in the project README, then reload this page." }] };
					}

					const defaultOrcid = await getProfileOrcid(ctx.content, ctx.schema) ?? "";
					const [manual, nightly] = await Promise.all([
						ctx.kv.get<string>(lastManualImportKey),
						defaultOrcid
							? new OptionsRepository(await getDb()).get<string>(`plugin:${nightlyOrcidPluginId}:${lastNightlySyncKey(defaultOrcid)}`)
							: null,
					]);
					const sync = { manual, nightly, configuredOrcid: defaultOrcid };
					if (input.type === "page_load" || !isImportAction) return importScreen(defaultOrcid, sync);

					const activeTab = tabIndex[action];
					const value = record(input.values)?.identifier;
					let currentOrcid = defaultOrcid;
					const error = (message: string) => importScreen(currentOrcid, sync, [{ type: "banner", variant: "error", title: message }], activeTab);

					let metadata: { citations: Citation[]; skipped: number; sourceWarnings: number; missingNote?: string };
					try {
						if (action === "orcid") {
							const identifier = normalizeOrcid(value);
							if (!identifier) return error("Enter a valid ORCID iD or profile URL.");
							currentOrcid = identifier;
							metadata = await fetchOrcid(ctx.http.fetch, identifier);
						} else if (action === "doi") {
							const identifier = normalizeDoi(value);
							if (!identifier) return error("Enter a valid DOI or DOI URL.");
							const citation = await fetchDoi(ctx.http.fetch, identifier);
							if (!citation) return error("No citation was found for that DOI. Check the identifier or add the publication manually.");
							metadata = { citations: [citation], skipped: 0, sourceWarnings: 0 };
						} else if (action === "pubmed") {
							const ids = parsePubmedIds(value);
							if (!ids.length) return error("Enter at least one valid PubMed ID (PMID) or PubMed URL.");
							const pubmed = await fetchPubmed(ctx.http.fetch, ids);
							if (!pubmed.citations.length && !pubmed.skipped) {
								return error("No matching PubMed articles were found for the provided IDs.");
							}
							const missingNote = pubmed.missingIds.length
								? `${pubmed.missingIds.length} PMID${pubmed.missingIds.length === 1 ? "" : "s"} not found (${pubmed.missingIds.slice(0, 5).join(", ")}${pubmed.missingIds.length > 5 ? ", …" : ""}).`
								: undefined;
							metadata = { citations: pubmed.citations, skipped: pubmed.skipped, sourceWarnings: 0, missingNote };
						} else {
							const rawBib = typeof value === "string" ? value.trim() : "";
							if (!rawBib) return error("Paste one or more BibTeX entries before importing.");
							const bib = parseBibtex(rawBib);
							if (!bib.citations.length && !bib.skipped) {
								return error("No BibTeX entries were recognized. Paste entries starting with @article{...} or similar.");
							}
							metadata = { citations: bib.citations, skipped: bib.skipped, sourceWarnings: 0 };
						}
					} catch (err) {
						return error(err instanceof Error ? err.message : "Publication metadata could not be loaded.");
					}

					const { added, duplicates, failed } = await saveDrafts(ctx.content, metadata.citations);
					if (!failed) {
						const completedAt = new Date().toISOString();
						await ctx.kv.set(lastManualImportKey, completedAt);
						sync.manual = completedAt;
					}
					const singleLookup = (action === "doi" || (action === "pubmed" && metadata.citations.length === 1)) && !added.length && duplicates.length === 1;
					const summary = singleLookup
						? "This publication already exists."
						: `${added.length} draft${added.length === 1 ? "" : "s"} created.`;
					const counts = [
						duplicates.length ? `${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"} skipped.` : "",
						metadata.skipped ? `${metadata.skipped} ${action === "bibtex" ? "entry" : "work"}${metadata.skipped === 1 ? "" : action === "bibtex" ? "ies" : "s"} with missing title or unsupported type skipped.` : "",
						metadata.missingNote ?? "",
						metadata.sourceWarnings ? "Some works had limited metadata in the source. Check their citation details before publishing." : "",
						failed ? `${failed} could not be saved. Run the import again to retry those records.` : "",
					].filter(Boolean).join(" ");
					const result: Block[] = [{ type: "banner", variant: failed || duplicates.length || metadata.missingNote ? "alert" : "default", title: summary, description: counts || undefined }];
					const item = metadata.citations.length === 1 ? added[0] ?? duplicates[0] : undefined;
					if (item) result.push({ type: "actions", elements: [{
						type: "link", appearance: "primary", label: "Open publication",
						target: { kind: "content", collection, id: item.id, locale: item.locale ?? undefined },
					}] });
					return importScreen(currentOrcid, sync, result, activeTab);
				},
			}),
		},
	});
}
