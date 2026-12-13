import { readFile } from "node:fs/promises";
import { ContentRepository, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const definition = seed.collections.find(({ slug }) => slug === "lab_members");
const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

function educationRows(text) {
	return (text ?? "").split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
		const parts = /^(.*?),\s+(.+?)\s+\((\d{4})\)$/.exec(line);
		return parts
			? { qualification: parts[1], institution: parts[2], year: Number(parts[3]) }
			: { qualification: line };
	});
}

function biographyBlocks(text) {
	return (text ?? "").split(/\n\s*\n/).filter((paragraph) => paragraph.trim()).map((paragraph, i) => ({
		_type: "block",
		_key: `biography-${i}`,
		style: "normal",
		markDefs: [],
		children: [{ _type: "span", _key: `biography-${i}-text`, marks: [], text: paragraph }],
	}));
}

try {
	const registry = new SchemaRegistry(db);
	const members = await registry.getCollection(definition.slug);
	if (!members) throw new Error("Lab Members is missing. Apply the site schema first.");
	for (const field of definition.fields) {
		const existing = await registry.getField(definition.slug, field.slug);
		if (!existing) await registry.createField(definition.slug, field);
		else if (existing.type !== field.type) throw new Error(`Lab Members field ${field.slug} has an unexpected type.`);
		else if (field.indexed && !existing.indexed) await registry.updateField(definition.slug, field.slug, { indexed: true });
		else if (field.slug === "bio" && existing.label === "Short biography") {
			await registry.updateField(definition.slug, field.slug, { label: field.label });
		}
	}
	const currentFields = (await registry.getCollectionWithFields(definition.slug)).fields.map(({ slug }) => slug);
	const standardFields = definition.fields.map(({ slug }) => slug);
	const orderedFields = [...standardFields, ...currentFields.filter((slug) => !standardFields.includes(slug))];
	if (orderedFields.some((slug, i) => slug !== currentFields[i])) {
		await db.transaction().execute((trx) => new SchemaRegistry(trx).reorderFields(definition.slug, orderedFields));
	}
	const supports = [...new Set([...members.supports, ...definition.supports])];
	if (supports.length !== members.supports.length || !members.titleField) {
		await registry.updateCollection(definition.slug, { supports, titleField: members.titleField ?? definition.titleField });
	}

	if (await registry.getCollection("professor_profiles")) {
		await db.transaction().execute(async (trx) => {
			const content = new ContentRepository(trx);
			const { items: current } = await content.findMany(definition.slug, {
				where: { fieldFilters: { principal_investigator: true } }, limit: 2,
			});
			if (current.length > 1) throw new Error("Select a single principal investigator before migrating.");
			if (current.length === 0) {
				const { items } = await content.findMany("professor_profiles", { limit: 2 });
				if (items.length > 1) throw new Error("Select a principal investigator in Lab Members before hiding the old editor.");
				const source = items[0];
				if (source) {
					const { academic_title, professional_email, homepage_url, biography, education, ...details } = source.data;
					const data = Object.fromEntries(definition.fields
						.filter(({ slug }) => details[slug] != null)
						.map(({ slug }) => [slug, details[slug]]));
					await content.create({
						type: definition.slug,
						slug: source.slug,
						locale: source.locale,
						status: source.status === "published" ? "published" : "draft",
						authorId: source.authorId,
						createdAt: source.createdAt,
						publishedAt: source.publishedAt,
						data: {
							...data,
							principal_investigator: true,
							role: academic_title,
							email: professional_email,
							profile_url: homepage_url,
							biography: biographyBlocks(biography),
							education: educationRows(education),
						},
					});
				}
			}
			await trx.updateTable("_emdash_collections").set({ hidden: 1 }).where("slug", "=", "professor_profiles").execute();
		});
	}
	console.log("Lab Members profile migration complete.");
} finally {
	await db.destroy();
}
