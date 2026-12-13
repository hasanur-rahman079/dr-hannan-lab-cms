import type { Block, BlockResponse } from "@emdash-cms/blocks";
import { ContentSaveRejectedError, definePlugin, definePluginRoute, OptionsRepository } from "emdash";
import type { ContentAccess, PluginContext } from "emdash";
import { getDb } from "emdash/runtime";
import { parseCalendarDate } from "../utils/lab-content";
import { findPrincipalInvestigator } from "../utils/principal-investigator";
import { formatSyncDate } from "../utils/sync-date";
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

function importScreen(
	defaultOrcid: string,
	sync: { manual: string | null; nightly: string | null; configuredOrcid: string },
	result: Block[] = [],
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
				type: "columns", block_id: "import-methods",
				columns: [
					[
						{ type: "header", text: "Import by DOI" },
						{ type: "context", text: "Look up the citation for one publication." },
						{
							type: "form", block_id: "doi-form",
							fields: [{ type: "text_input", action_id: "identifier", label: "DOI or DOI URL", placeholder: "10.1234/example" }],
							submit: { action_id: "doi", label: "Create draft" },
						},
					],
					[
						{ type: "header", text: "Import from ORCID" },
						{ type: "context", text: "Import a bibliography and skip existing records." },
						{
							type: "form", block_id: "orcid-form",
							fields: [{ type: "text_input", action_id: "identifier", label: "ORCID iD or profile URL", initial_value: defaultOrcid, placeholder: "0000-0000-0000-0000" }],
							submit: { action_id: "orcid", label: "Import drafts" },
						},
					],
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
		allowedHosts: ["api.crossref.org", "api.datacite.org", "pub.orcid.org"],
		admin: { pages: [{ path: page, label: "Import publications", icon: "download" }] },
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
				request: { body: "json", maxBytes: 8192 },
				async handler(ctx): Promise<BlockResponse> {
					const input = record(ctx.input);
					const action = input?.action_id;
					if (!ctx.content?.create || !ctx.http || !ctx.schema ||
						(input?.type !== "page_load" && (input?.type !== "form_submit" || (action !== "doi" && action !== "orcid")))) {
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
					if (input.type === "page_load") return importScreen(defaultOrcid, sync);

					const value = record(input.values)?.identifier;
					const identifier = action === "doi" ? normalizeDoi(value) : normalizeOrcid(value);
					const currentOrcid = action === "orcid" ? identifier ?? defaultOrcid : defaultOrcid;
					const error = (message: string) => importScreen(currentOrcid, sync, [{ type: "banner", variant: "error", title: message }]);
					if (!identifier) return error(action === "doi" ? "Enter a valid DOI or DOI URL." : "Enter a valid ORCID iD or profile URL.");

					let metadata;
					try {
						if (action === "orcid") {
							metadata = await fetchOrcid(ctx.http.fetch, identifier);
						} else {
							const citation = await fetchDoi(ctx.http.fetch, identifier);
							if (!citation) return error("No citation was found for that DOI. Check the identifier or add the publication manually.");
							metadata = { citations: [citation], skipped: 0, sourceWarnings: 0 };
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
					const summary = action === "doi" && duplicates.length
						? "A publication with this DOI or title already exists."
						: `${added.length} draft${added.length === 1 ? "" : "s"} created.`;
					const counts = [
						duplicates.length ? `${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"} skipped.` : "",
						metadata.skipped ? `${metadata.skipped} work${metadata.skipped === 1 ? "" : "s"} with an unsupported type or missing title skipped.` : "",
						metadata.sourceWarnings ? "Some works had limited metadata in the source. Check their citation details before publishing." : "",
						failed ? `${failed} could not be saved. Run the import again to retry those records.` : "",
					].filter(Boolean).join(" ");
					const result: Block[] = [{ type: "banner", variant: failed || duplicates.length ? "alert" : "default", title: summary, description: counts || undefined }];
					const item = action === "doi" ? added[0] ?? duplicates[0] : undefined;
					if (item) result.push({ type: "actions", elements: [{
						type: "link", appearance: "primary", label: "Open publication",
						target: { kind: "content", collection, id: item.id, locale: item.locale ?? undefined },
					}] });
					return importScreen(currentOrcid, sync, result);
				},
			}),
		},
	});
}
