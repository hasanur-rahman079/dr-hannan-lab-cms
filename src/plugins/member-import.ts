import type { Block, BlockResponse, EditorDraftPatchOperation } from "@emdash-cms/blocks";
import { definePlugin, definePluginRoute } from "emdash";
import type { ContentAccess, PluginContext } from "emdash";
import { fetchOrcidProfile, normalizeOrcid } from "./publication-metadata";
import type { OrcidProfile } from "./publication-metadata";

const collection = "lab_members";
const page = "/import";
const panelRoute = "editor/orcid-autofill";
const requiredFields = ["name", "orcid_url", "education"] as const;
const readDraftFields = [
	"name",
	"member_status",
	"role",
	"department",
	"institution",
	"country",
	"current_position",
	"current_institution",
	"current_country",
	"email",
	"profile_url",
	"scholar_url",
	"researchgate_url",
	"scopus_url",
	"linkedin_url",
	"facebook_url",
	"orcid_url",
	"bio",
	"research_interests",
	"education",
] as const;
const patchDraftFields = readDraftFields.filter((field) => field !== "member_status");
type MemberItem = Awaited<ReturnType<ContentAccess["list"]>>["items"][number];

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizedText(value: unknown): string {
	return typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") : "";
}

function sameMember(profile: OrcidProfile, data: Record<string, unknown>): boolean {
	const existingOrcid = normalizeOrcid(data.orcid_url);
	if (existingOrcid) return existingOrcid === profile.orcid;
	const profileName = normalizedText(profile.name);
	const itemName = normalizedText(data.name);
	if (!profileName || profileName !== itemName) return false;
	if (profile.email && typeof data.email === "string" && data.email.trim()) {
		return profile.email.toLowerCase() === data.email.trim().toLowerCase();
	}
	const profileInst = normalizedText(profile.institution);
	const itemInst = normalizedText(data.institution);
	return !profileInst || !itemInst || profileInst === itemInst;
}

async function* listMembers(content: ContentAccess) {
	let cursor: string | undefined;
	do {
		const page = await content.list(collection, { limit: 100, cursor });
		yield* page.items;
		cursor = page.cursor;
	} while (cursor);
}

export async function hasMemberSchema(schema: NonNullable<PluginContext["schema"]>): Promise<boolean> {
	const definition = await schema.getCollection(collection);
	return Boolean(definition && requiredFields.every((slug) => definition.fields.some((field) => field.slug === slug)));
}

function memberFieldsObject(profile: OrcidProfile, isAlumni = false): Record<string, unknown> {
	const fields: Record<string, unknown> = {
		name: profile.name,
		orcid_url: profile.orcid_url,
	};
	if (isAlumni) {
		if (profile.role) fields.current_position = profile.role;
		if (profile.institution) fields.current_institution = profile.institution;
		if (profile.country) fields.current_country = profile.country;
	} else {
		fields.member_status = "active";
		if (profile.role) fields.role = profile.role;
		if (profile.department) fields.department = profile.department;
		if (profile.institution) fields.institution = profile.institution;
		if (profile.country) fields.country = profile.country;
	}
	if (profile.email) fields.email = profile.email;
	if (profile.profile_url) fields.profile_url = profile.profile_url;
	if (profile.scholar_url) fields.scholar_url = profile.scholar_url;
	if (profile.researchgate_url) fields.researchgate_url = profile.researchgate_url;
	if (profile.scopus_url) fields.scopus_url = profile.scopus_url;
	if (profile.linkedin_url) fields.linkedin_url = profile.linkedin_url;
	if (profile.facebook_url) fields.facebook_url = profile.facebook_url;
	if (profile.bio) fields.bio = profile.bio;
	if (profile.research_interests) fields.research_interests = profile.research_interests;
	if (profile.education.length) fields.education = profile.education;
	return fields;
}

function toMemberPatch(profile: OrcidProfile, isAlumni: boolean): EditorDraftPatchOperation[] {
	const entries = Object.entries(memberFieldsObject(profile, isAlumni)).filter(([field]) => field !== "member_status");
	return entries.map(([field, value]) => ({ op: "set", field, value }));
}

function extractedFieldsBlock(profile: OrcidProfile): Block {
	const items: Array<{ label: string; value: string }> = [
		{ label: "Name", value: profile.name },
		{ label: "Role", value: profile.role ?? "Not listed on ORCID" },
		{ label: "Affiliation", value: profile.affiliation ?? "Not listed on ORCID" },
		{ label: "Country", value: profile.country ?? "Not listed on ORCID" },
		{ label: "ORCID profile", value: profile.orcid_url },
	];
	if (profile.email) items.push({ label: "Email", value: profile.email });
	if (profile.education.length) {
		items.push({
			label: "Education entries",
			value: profile.education.map((e) => [e.qualification, e.institution, e.year].filter(Boolean).join(" · ")).join("; "),
		});
	}
	if (profile.research_interests) items.push({ label: "Research interests", value: profile.research_interests });
	return { type: "fields", block_id: "extracted-member-profile", fields: items };
}

function importScreen(orcidValue: string, result: Block[] = [], toast?: BlockResponse["toast"]): BlockResponse {
	return {
		toast,
		blocks: [
			{
				type: "context",
				block_id: "member-help",
				text: "Enter a lab member’s ORCID iD or profile URL to pre-fill their role, institution, research interests, and education history into an editable draft.",
			},
			...result,
			{
				type: "form",
				block_id: "orcid-member-form",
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
				text: "Fill name, affiliation, bio, research interests, and education directly from an ORCID profile.",
			},
			...result,
			{
				type: "form",
				block_id: "orcid-member-panel-form",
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

export function createPlugin() {
	return definePlugin({
		id: "member-import",
		version: "1.0.0",
		displayName: "Lab member import",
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
			pages: [{ path: page, label: "Import lab member", icon: "users" }],
			editorPanels: [{
				id: "member-orcid-autofill",
				title: "ORCID profile autofill",
				route: panelRoute,
				collections: [collection],
				draft: {
					read: { fields: [...readDraftFields] },
					patch: { fields: [...patchDraftFields] },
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

					if (!await hasMemberSchema(ctx.schema)) {
						return {
							blocks: [{
								type: "banner",
								variant: "error",
								title: "Lab Members needs a schema update",
								description: "Ensure the collection includes name, orcid_url, and education fields.",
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

					let profile: OrcidProfile;
					try {
						profile = await fetchOrcidProfile(ctx.http.fetch, orcid);
					} catch (err) {
						const message = err instanceof Error ? err.message : "ORCID profile could not be loaded.";
						return importScreen(orcid, [{ type: "banner", variant: "error", title: message }], { message, type: "error" });
					}

					let duplicate: MemberItem | undefined;
					for await (const existing of listMembers(ctx.content)) {
						if (sameMember(profile, existing.data)) {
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
								title: `“${label}” is already listed in Lab Members.`,
								description: "Open the existing member to review details or refresh fields from ORCID.",
							},
							{
								type: "actions",
								elements: [{
									type: "link",
									appearance: "primary",
									label: "Open lab member",
									target: { kind: "content", collection, id: duplicate.id, locale: duplicate.locale ?? undefined },
								}],
							},
						], { message: "Lab member already exists.", type: "info" });
					}

					const created = await ctx.content.create(collection, memberFieldsObject(profile));
					return importScreen("", [
						{
							type: "banner",
							variant: "default",
							title: `Draft created for ${profile.name}`,
							description: "Review the pre-filled profile, upload a portrait, adjust status if needed, then publish.",
						},
						extractedFieldsBlock(profile),
						{
							type: "actions",
							elements: [{
								type: "link",
								appearance: "primary",
								label: "Review & publish lab member",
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
						return panelScreen(normalizeOrcid(saved?.data.orcid_url) ?? "");
					}

					if (input?.type !== "form_submit" || input.action_id !== "autofill") {
						const fields = record(record(input?.draft)?.fields);
						return panelScreen(normalizeOrcid(fields?.orcid_url) ?? "");
					}

					const rawValue = typeof record(input.values)?.identifier === "string" ? String(record(input.values)?.identifier) : "";
					const orcid = normalizeOrcid(rawValue);
					if (!orcid) {
						const message = "Enter a valid ORCID iD or profile URL.";
						return panelScreen(rawValue.trim(), [{ type: "banner", variant: "error", title: message }], {
							toast: { message, type: "error" },
						});
					}

					let profile: OrcidProfile;
					try {
						profile = await fetchOrcidProfile(ctx.http.fetch, orcid);
					} catch (err) {
						const message = err instanceof Error ? err.message : "ORCID profile could not be loaded.";
						return panelScreen(orcid, [{ type: "banner", variant: "error", title: message }], {
							toast: { message, type: "error" },
						});
					}

					const draftFields = record(record(input.draft)?.fields);
					const saved = entry ? await ctx.content.get(collection, entry.id) : null;
					const statusValue = draftFields?.member_status ?? saved?.data.member_status;
					const isAlumni = typeof statusValue === "string" && statusValue.trim().toLowerCase() === "alumni";

					const notes = [
						profile.education.length ? `${profile.education.length} education ${profile.education.length === 1 ? "entry" : "entries"}` : "",
						profile.bio ? "bio" : "",
						profile.research_interests ? "research interests" : "",
					].filter(Boolean);

					return panelScreen(orcid, [{
						type: "banner",
						variant: "default",
						title: `Pre-filled profile for ${profile.name}`,
						description: notes.length
							? `Loaded ${isAlumni ? "current alumni position/location" : "affiliation"} and ${notes.join(", ")} into this draft—save or publish when ready.`
							: `Loaded ${isAlumni ? "alumni " : ""}profile into this draft—save or publish when ready.`,
					}], {
						toast: { message: "Lab member fields pre-filled for review.", type: "success" },
						patch: {
							type: "editor-draft-patch",
							operations: toMemberPatch(profile, isAlumni),
						},
					});
				},
			}),
		},
	});
}
