import { readFile } from "node:fs/promises";
import { ContentRepository, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const targetSlugs = ["lab_members", "lab_collaborators", "research_areas", "research_projects", "publications"];
const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

async function syncRevisionData(trx, item, patch) {
	for (const revId of new Set([item.draftRevisionId, item.liveRevisionId].filter(Boolean))) {
		const revision = await trx.selectFrom("revisions").select(["id", "data"]).where("id", "=", revId).executeTakeFirst();
		if (!revision) continue;
		const parsed = typeof revision.data === "string" ? JSON.parse(revision.data) : revision.data;
		if (!parsed || typeof parsed !== "object") continue;
		await trx.updateTable("revisions")
			.set({ data: JSON.stringify({ ...parsed, ...patch }) })
			.where("id", "=", revId)
			.execute();
	}
}

try {
	const registry = new SchemaRegistry(db);
	for (const slug of targetSlugs) {
		const definition = seed.collections.find((entry) => entry.slug === slug);
		if (!definition) throw new Error(`Collection "${slug}" is missing from seed/seed.json.`);

		const existingCollection = await registry.getCollection(slug);
		if (!existingCollection) throw new Error(`Collection "${slug}" is missing from ${database}.`);

		for (const field of definition.fields) {
			const existing = await registry.getField(slug, field.slug);
			if (!existing) {
				await registry.createField(slug, field);
				continue;
			}
			if (existing.type !== field.type) {
				if (slug === "research_projects" && field.slug === "project_status" && existing.type === "string" && field.type === "select") {
					await db.updateTable("_emdash_fields")
						.set({
							type: "select",
							label: field.label,
							searchable: 0,
							validation: field.validation ? JSON.stringify(field.validation) : null,
						})
						.where("id", "=", existing.id)
						.execute();
					if (field.indexed && !existing.indexed) await registry.updateField(slug, field.slug, { indexed: true });
					continue;
				}
				throw new Error(`Field "${slug}.${field.slug}" has an unexpected type (${existing.type} -> ${field.type}).`);
			}
			const updates = {};
			if (field.label !== existing.label) updates.label = field.label;
			if (field.indexed && !existing.indexed) updates.indexed = true;
			if (JSON.stringify(field.validation ?? null) !== JSON.stringify(existing.validation ?? null)) {
				updates.validation = field.validation ?? null;
			}
			if (Object.keys(updates).length > 0) await registry.updateField(slug, field.slug, updates);
		}

		const currentFields = (await registry.getCollectionWithFields(slug)).fields.map((field) => field.slug);
		const standardFields = definition.fields.map((field) => field.slug);
		const orderedFields = [...standardFields, ...currentFields.filter((name) => !standardFields.includes(name))];
		if (orderedFields.some((name, index) => name !== currentFields[index])) {
			await db.transaction().execute((trx) => new SchemaRegistry(trx).reorderFields(slug, orderedFields));
		}
		if (definition.admin) {
			await registry.updateCollection(slug, { admin: definition.admin });
		}
		console.log(`Synced "${slug}":`, orderedFields.join(", "));
	}

	await db.transaction().execute(async (trx) => {
		const content = new ContentRepository(trx);

		const { items: projects } = await content.findMany("research_projects", { limit: 500 });
		for (const item of projects) {
			const status = typeof item.data.project_status === "string" ? item.data.project_status.trim() : "";
			if (!status || ["Active", "Completed", "Upcoming", "Under Review"].includes(status)) continue;
			const patch = { project_status: "Active" };
			if (item.data.start_year == null && status.includes("2025")) {
				patch.start_year = 2025;
				patch.end_year = 2026;
			} else if (item.data.start_year == null && status.includes("2024")) {
				patch.start_year = 2024;
				patch.end_year = 2025;
			}
			await content.update("research_projects", item.id, { data: { ...item.data, ...patch } });
			await syncRevisionData(trx, item, patch);
		}

		const { items: members } = await content.findMany("lab_members", { limit: 500 });
		for (const item of members) {
			const patch = {};
			if (!item.data.role_category) {
				if (item.data.principal_investigator) patch.role_category = "Principal Investigator";
				else if (item.data.role === "Research Assistant") patch.role_category = "Research Assistant";
			}
			if (!item.data.country && item.data.institution === "Bangladesh Agricultural University") {
				patch.country = "Bangladesh";
			}
			if (Object.keys(patch).length > 0) {
				await content.update("lab_members", item.id, { data: { ...item.data, ...patch } });
				await syncRevisionData(trx, item, patch);
			}
		}

		const { items: collabs } = await content.findMany("lab_collaborators", { limit: 500 });
		for (const item of collabs) {
			if (!item.data.country && String(item.data.affiliation ?? "").includes("Bangladesh Agricultural University")) {
				const patch = { country: "Bangladesh" };
				await content.update("lab_collaborators", item.id, { data: { ...item.data, ...patch } });
				await syncRevisionData(trx, item, patch);
			}
		}
	});
} finally {
	await db.destroy();
}
