import { readFile } from "node:fs/promises";
import { SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const targetSlugs = ["lab_members", "research_areas", "research_projects", "publications"];
const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

try {
	const registry = new SchemaRegistry(db);
	for (const slug of targetSlugs) {
		const definition = seed.collections.find((entry) => entry.slug === slug);
		if (!definition) throw new Error(`Collection "${slug}" is missing from seed/seed.json.`);

		const existingCollection = await registry.getCollection(slug);
		if (!existingCollection) throw new Error(`Collection "${slug}" is missing from ${database}.`);

		for (const field of definition.fields) {
			const existing = await registry.getField(slug, field.slug);
			if (!existing) await registry.createField(slug, field);
			else if (existing.type !== field.type) throw new Error(`Field "${slug}.${field.slug}" has an unexpected type.`);
			else if (field.indexed && !existing.indexed) await registry.updateField(slug, field.slug, { indexed: true });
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
} finally {
	await db.destroy();
}
