import { getEmDashCollection } from "emdash";
import type { ContentAccess, PluginContext } from "emdash";

export async function getPrincipalInvestigator() {
	const { entries, cacheHint } = await getEmDashCollection("lab_members", {
		status: "published", where: { principal_investigator: "1" }, limit: 2,
	});
	return { profile: entries.length === 1 ? entries[0].data : undefined, cacheHint };
}

export async function findPrincipalInvestigator(content: ContentAccess, schema: PluginContext["schema"]) {
	const members = await schema?.getCollection("lab_members");
	if (!members?.fields.some((field) => field.slug === "principal_investigator")) return;
	const { items } = await content.list("lab_members", {
		limit: 2, where: { status: "published", fieldFilters: { principal_investigator: true } },
	});
	return items.length === 1 ? items[0] : undefined;
}
