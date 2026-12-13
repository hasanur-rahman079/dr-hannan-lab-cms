import type { Block, BlockResponse, EditorDraftPatchOperation } from "@emdash-cms/blocks";
import { definePlugin, definePluginRoute } from "emdash";
import type { ContentAccess, PluginContext } from "emdash";
import { fetchOrcidCollaborator, normalizeOrcid } from "./publication-metadata";
import type { OrcidCollaborator } from "./publication-metadata";

const collection = "lab_collaborators";
const page = "/import";
const panelRoute = "editor/orcid-autofill";
const collaboratorFields = ["name", "affiliation", "country", "summary", "website_url"] as const;
type CollaboratorItem = Awaited<ReturnType<ContentAccess["list"]>>["items"][number];

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizedText(value: unknown): string {
	return typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") : "";
}

function sameCollaborator(profile: OrcidCollaborator, data: Record<string, unknown>): boolean {
	const existingOrcid = normalizeOrcid(data.website_url);
	if (existingOrcid) return existingOrcid === profile.orcid;
	const profileName = normalizedText(profile.name);
	const itemName = normalizedText(data.name);
	if (!profileName || profileName !== itemName) return false;
	const profileAffiliation = normalizedText(profile.affiliation);
	const itemAffiliation = normalizedText(data.affiliation);
	return !profileAffiliation || !itemAffiliation || profileAffiliation === itemAffiliation;
}

async function* listCollaborators(content: ContentAccess) {
	let cursor: string | undefined;
	do {
		const page = await content.list(collection, { limit: 100, cursor });
		yield* page.items;
		cursor = page.cursor;
	} while (cursor);
}

export async function hasCollaboratorSchema(schema: NonNullable<PluginContext["schema"]>): Promise<boolean> {
	const definition = await schema.getCollection(collection);
	return Boolean(definition && collaboratorFields.every((slug) => definition.fields.some((field) => field.slug === slug)));
}

function extractedFieldsBlock(profile: OrcidCollaborator): Block {
	const items: Array<{ label: string; value: string }> = [
		{ label: "Name", value: profile.name },
		{ label: "Affiliation", value: profile.affiliation ?? "Not listed on ORCID" },
		{ label: "Country", value: profile.country ?? "Not listed on ORCID" },
		{ label: "Website or profile", value: profile.website_url },
	];
	if (profile.summary) items.push({ label: "About the collaboration", value: profile.summary });
	if (profile.researcher_urls.length) items.push({ label: "Other profile links", value: profile.researcher_urls.join(", ") });
	return { type: "fields", block_id: "extracted-profile", fields: items };
}

function importScreen(orcidValue: string, result: Block[] = [], toast?: BlockResponse["toast"]): BlockResponse {
	return {
		toast,
		blocks: [
			{
				type: "context",
				block_id: "collaborator-help",
				text: "Enter a collaborator’s ORCID iD or profile link to create a draft with their name, affiliation, and public bio ready for review.",
			},
			...result,
			{
				type: "form",
				block_id: "orcid-collaborator-form",
				fields: [
					{
						type: "text_input",
						action_id: "identifier",
						label: "ORCID iD or profile URL",
						initial_value: orcidValue,
						placeholder: "0000-0000-0000-0000",
					},
				],
				submit: { action_id: "orcid", label: "Extract & create draft" },
			},
		],
	};
}

function panelScreen(
	orcidValue: string,
	result: Block[] = [],
	extras: Pick<BlockResponse, "toast" | "patch"> = {},
): BlockResponse {
	return {
		...extras,
		blocks: [
			{
				type: "context",
				text: "Look up an ORCID record to pre-fill collaborator fields in this draft for review.",
			},
			...result,
			{
				type: "form",
				block_id: "orcid-panel-form",
				fields: [
					{
						type: "text_input",
						action_id: "identifier",
						label: "ORCID iD or profile URL",
						initial_value: orcidValue,
						placeholder: "0000-0000-0000-0000",
					},
				],
				submit: { action_id: "autofill", label: "Fill fields from ORCID" },
			},
		],
	};
}

function toDraftPatch(profile: OrcidCollaborator): EditorDraftPatchOperation[] {
	const operations: EditorDraftPatchOperation[] = [
		{ op: "set", field: "name", value: profile.name },
		{ op: "set", field: "website_url", value: profile.website_url },
	];
	if (profile.affiliation) operations.push({ op: "set", field: "affiliation", value: profile.affiliation });
	if (profile.country) operations.push({ op: "set", field: "country", value: profile.country });
	if (profile.summary) operations.push({ op: "set", field: "summary", value: profile.summary });
	return operations;
}

export function createPlugin() {
	return definePlugin({
		id: "collaborator-import",
		version: "1.0.0",
		displayName: "Collaborator import",
		capabilities: [
			"content:read",
			"content:write",
			"schema:read",
			"network:request",
			"admin.editor-draft:read",
			"admin.editor-draft:patch",
		],
		allowedHosts: ["pub.orcid.org"],
		admin: {
			pages: [{ path: page, label: "Import collaborator", icon: "users" }],
			editorPanels: [{
				id: "orcid-autofill",
				title: "ORCID profile autofill",
				route: panelRoute,
				collections: [collection],
				draft: {
					read: { fields: [...collaboratorFields] },
					patch: { fields: [...collaboratorFields] },
				},
			}],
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
						(input?.type !== "page_load" && (input?.type !== "form_submit" || action !== "orcid"))) {
						return { blocks: [] };
					}

					if (!await hasCollaboratorSchema(ctx.schema)) {
						return {
							blocks: [{
								type: "banner",
								variant: "error",
								title: "Lab Collaborators needs a schema update",
								description: "Ensure the collection includes name, affiliation, summary, and website_url fields.",
							}],
						};
					}

					if (input.type === "page_load") return importScreen("");

					const rawValue = typeof record(input.values)?.identifier === "string" ? String(record(input.values)?.identifier) : "";
					const orcid = normalizeOrcid(rawValue);
					if (!orcid) {
						return importScreen(rawValue.trim(), [{
							type: "banner",
							variant: "error",
							title: "Enter a valid ORCID iD or profile URL.",
						}], { message: "Enter a valid ORCID iD or profile URL.", type: "error" });
					}

					let profile: OrcidCollaborator;
					try {
						profile = await fetchOrcidCollaborator(ctx.http.fetch, orcid);
					} catch (err) {
						const message = err instanceof Error ? err.message : "ORCID profile could not be loaded.";
						return importScreen(orcid, [{ type: "banner", variant: "error", title: message }], { message, type: "error" });
					}

					let duplicate: CollaboratorItem | undefined;
					for await (const existing of listCollaborators(ctx.content)) {
						if (sameCollaborator(profile, existing.data)) {
							duplicate = existing;
							break;
						}
					}
					if (duplicate) {
						const label = typeof duplicate.data.name === "string" ? duplicate.data.name : profile.name;
						return importScreen(orcid, [
							{
								type: "banner",
								variant: "alert",
								title: `“${label}” is already listed in Lab Collaborators.`,
								description: "Open the existing entry to review details or refresh its fields from ORCID.",
							},
							{
								type: "actions",
								elements: [{
									type: "link",
									appearance: "primary",
									label: "Open collaborator",
									target: { kind: "content", collection, id: duplicate.id, locale: duplicate.locale ?? undefined },
								}],
							},
						], { message: "Collaborator already exists.", type: "info" });
					}

					const fields: Record<string, unknown> = {
						name: profile.name,
						website_url: profile.website_url,
					};
					if (profile.affiliation) fields.affiliation = profile.affiliation;
					if (profile.country) fields.country = profile.country;
					if (profile.summary) fields.summary = profile.summary;

					const created = await ctx.content.create(collection, fields);
					return importScreen("", [
						{
							type: "banner",
							variant: "default",
							title: `Draft created for ${profile.name}`,
							description: "Review the pre-filled details, add a photo if needed, then publish.",
						},
						extractedFieldsBlock(profile),
						{
							type: "actions",
							elements: [{
								type: "link",
								appearance: "primary",
								label: "Review & publish collaborator",
								target: { kind: "content", collection, id: created.id, locale: created.locale ?? undefined },
							}],
						},
					], { message: `Draft created for ${profile.name}.`, type: "success" });
				},
			}),
			[panelRoute]: definePluginRoute({
				methods: ["POST"],
				permission: "content:edit_own",
				request: { body: "json", maxBytes: 256 * 1024 },
				async handler(ctx): Promise<BlockResponse> {
					const input = record(ctx.input);
					if (!ctx.content || !ctx.http) return { blocks: [] };

					const entry = ctx.ui?.surface === "content-editor-panel" ? ctx.ui.entry : undefined;
					if (input?.type === "panel_load") {
						const saved = entry ? await ctx.content.get(collection, entry.id) : null;
						const initial = normalizeOrcid(saved?.data.website_url) ?? "";
						return panelScreen(initial);
					}

					if (input?.type !== "form_submit" || input.action_id !== "autofill") {
						const draftFields = record(record(input?.draft)?.fields);
						return panelScreen(normalizeOrcid(draftFields?.website_url) ?? "");
					}

					const rawValue = typeof record(input.values)?.identifier === "string" ? String(record(input.values)?.identifier) : "";
					const orcid = normalizeOrcid(rawValue);
					if (!orcid) {
						const message = "Enter a valid ORCID iD or profile URL.";
						return panelScreen(rawValue.trim(), [{ type: "banner", variant: "error", title: message }], {
							toast: { message, type: "error" },
						});
					}

					let profile: OrcidCollaborator;
					try {
						profile = await fetchOrcidCollaborator(ctx.http.fetch, orcid);
					} catch (err) {
						const message = err instanceof Error ? err.message : "ORCID profile could not be loaded.";
						return panelScreen(orcid, [{ type: "banner", variant: "error", title: message }], {
							toast: { message, type: "error" },
						});
					}

					const resultBlocks: Block[] = [{
						type: "banner",
						variant: "default",
						title: `Pre-filled fields for ${profile.name}`,
						description: "Changes are loaded into this editor draft—save or publish when you’re ready.",
					}];
					if (profile.researcher_urls.length) {
						resultBlocks.push({
							type: "context",
							text: `ORCID researcher links: ${profile.researcher_urls.join(", ")}`,
						});
					}

					return panelScreen(orcid, resultBlocks, {
						toast: { message: "Collaborator fields pre-filled for review.", type: "success" },
						patch: {
							type: "editor-draft-patch",
							operations: toDraftPatch(profile),
						},
					});
				},
			}),
		},
	});
}
