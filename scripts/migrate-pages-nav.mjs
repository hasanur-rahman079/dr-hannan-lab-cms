import { readFile } from "node:fs/promises";
import { ContentRepository, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const definition = seed.collections.find(({ slug }) => slug === "pages");
if (!definition) throw new Error("Pages definition is missing from seed/seed.json.");

const starterAboutPrefix = "This is the about page. Edit it in the admin panel";
const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

function isStarterAbout(item) {
	if (item.slug !== "about") return false;
	const firstBlock = Array.isArray(item.data.content) ? item.data.content[0] : undefined;
	const firstSpan = Array.isArray(firstBlock?.children) ? firstBlock.children[0] : undefined;
	return typeof firstSpan?.text === "string" && firstSpan.text.startsWith(starterAboutPrefix);
}

try {
	const registry = new SchemaRegistry(db);
	const pages = await registry.getCollection(definition.slug);
	if (!pages) throw new Error("Pages collection is missing. Apply the site schema first.");

	for (const field of definition.fields) {
		const existing = await registry.getField(definition.slug, field.slug);
		if (!existing) await registry.createField(definition.slug, field);
		else if (existing.type !== field.type) throw new Error(`Pages field ${field.slug} has an unexpected type.`);
		else if (field.indexed && !existing.indexed) await registry.updateField(definition.slug, field.slug, { indexed: true });
	}

	const currentFields = (await registry.getCollectionWithFields(definition.slug)).fields.map(({ slug }) => slug);
	const standardFields = definition.fields.map(({ slug }) => slug);
	const orderedFields = [...standardFields, ...currentFields.filter((slug) => !standardFields.includes(slug))];
	if (orderedFields.some((slug, i) => slug !== currentFields[i])) {
		await db.transaction().execute((trx) => new SchemaRegistry(trx).reorderFields(definition.slug, orderedFields));
	}

	if (definition.admin) {
		await registry.updateCollection(definition.slug, { admin: definition.admin });
	}

	await db.transaction().execute(async (trx) => {
		const content = new ContentRepository(trx);
		const { items } = await content.findMany(definition.slug, { limit: 500 });
		for (const item of items) {
			const updates = {};
			if (item.data.show_in_nav == null) {
				updates.data = { ...item.data, show_in_nav: true };
			}
			if (item.status === "published" && isStarterAbout(item)) {
				updates.status = "draft";
			}
			if (Object.keys(updates).length > 0) {
				await content.update(definition.slug, item.id, updates);
			}
		}
	});

	console.log("Pages navigation migration complete.");
} finally {
	await db.destroy();
}
