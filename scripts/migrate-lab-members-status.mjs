import { readFile } from "node:fs/promises";
import { ContentRepository, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const definition = seed.collections.find(({ slug }) => slug === "lab_members");
if (!definition) throw new Error("Lab Members definition is missing from seed/seed.json.");

const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

try {
	const registry = new SchemaRegistry(db);
	const members = await registry.getCollection(definition.slug);
	if (!members) throw new Error("Lab Members is missing. Apply the site schema first.");

	for (const field of definition.fields) {
		const existing = await registry.getField(definition.slug, field.slug);
		if (!existing) await registry.createField(definition.slug, field);
		else if (existing.type !== field.type) throw new Error(`Lab Members field ${field.slug} has an unexpected type.`);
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
		const trxRegistry = new SchemaRegistry(trx);
		const content = new ContentRepository(trx);
		const { items: existingMembers } = await content.findMany(definition.slug, { limit: 500 });

		for (const item of existingMembers) {
			if (item.data.member_status) continue;
			await content.update(definition.slug, item.id, {
				data: { ...item.data, member_status: "active" },
			});
			const revisionId = item.draftRevisionId ?? item.liveRevisionId;
			if (revisionId) {
				const revision = await trx.selectFrom("revisions").select(["id", "data"]).where("id", "=", revisionId).executeTakeFirst();
				if (revision) {
					const parsed = typeof revision.data === "string" ? JSON.parse(revision.data) : revision.data;
					if (parsed && typeof parsed === "object" && !parsed.member_status) {
						await trx.updateTable("revisions")
							.set({ data: JSON.stringify({ ...parsed, member_status: "active" }) })
							.where("id", "=", revisionId)
							.execute();
					}
				}
			}
		}

		if (await trxRegistry.getCollection("lab_alumni")) {
			const { items: alumniItems } = await content.findMany("lab_alumni", { limit: 500 });
			const existingSlugs = new Set(existingMembers.map(({ slug }) => slug).filter(Boolean));
			for (const source of alumniItems) {
				if (source.slug && existingSlugs.has(source.slug)) continue;
				const { lab_role, ...details } = source.data;
				const data = Object.fromEntries(definition.fields
					.filter(({ slug }) => details[slug] != null)
					.map(({ slug }) => [slug, details[slug]]));
				await content.create({
					type: definition.slug,
					slug: source.slug ?? undefined,
					locale: source.locale,
					status: source.status === "published" ? "published" : "draft",
					authorId: source.authorId ?? undefined,
					createdAt: source.createdAt,
					publishedAt: source.publishedAt,
					data: {
						...data,
						...(lab_role != null ? { role: lab_role } : {}),
						member_status: "alumni",
					},
				});
				if (source.slug) existingSlugs.add(source.slug);
			}
			await trx.updateTable("_emdash_collections").set({ hidden: 1 }).where("slug", "=", "lab_alumni").execute();
		}
	});

	console.log("Lab Members status migration complete.");
} finally {
	await db.destroy();
}
