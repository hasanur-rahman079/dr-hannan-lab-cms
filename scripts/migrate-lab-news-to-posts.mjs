import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ContentRepository, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";

const seed = JSON.parse(await readFile(new URL("../seed/seed.json", import.meta.url), "utf8"));
const postsDefinition = seed.collections.find(({ slug }) => slug === "posts");
if (!postsDefinition) throw new Error("Posts definition is missing from seed/seed.json.");

const categorySeed = seed.taxonomies?.find(({ name }) => name === "category");
const defaultCategoryBySlug = new Map(
	(seed.content?.posts ?? []).map((entry) => [entry.slug, entry.taxonomies?.category ?? []]),
);

const database = process.argv[2] ?? "./data.db";
const db = new Kysely({ dialect: createDialect({ url: database }) });

function createId() {
	return randomBytes(13).toString("hex");
}

function toPublishedIso(value, fallback) {
	if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
		const date = new Date(`${value.trim()}T00:00:00.000Z`);
		if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.trim()) {
			return date.toISOString();
		}
	}
	return fallback ?? null;
}

try {
	const registry = new SchemaRegistry(db);
	const posts = await registry.getCollection(postsDefinition.slug);
	if (!posts) throw new Error("Posts collection is missing. Apply the site schema first.");

	for (const field of postsDefinition.fields) {
		const existing = await registry.getField(postsDefinition.slug, field.slug);
		if (!existing) await registry.createField(postsDefinition.slug, field);
		else if (existing.type !== field.type) throw new Error(`Posts field ${field.slug} has an unexpected type.`);
	}

	if (postsDefinition.dateField && posts.dateField !== postsDefinition.dateField) {
		await registry.updateCollection(postsDefinition.slug, { dateField: postsDefinition.dateField });
	}

	const hasLegacyPublishedOn = Boolean(await registry.getField(postsDefinition.slug, "published_on"));

	await db.transaction().execute(async (trx) => {
		const trxRegistry = new SchemaRegistry(trx);
		const content = new ContentRepository(trx);

		// Ensure seed category terms exist so migrated news items can be categorized immediately.
		const categoryTermGroups = new Map();
		const existingCategories = await trx
			.selectFrom("taxonomies")
			.select(["id", "slug", "translation_group", "sort_order"])
			.where("name", "=", "category")
			.execute();
		let nextSortOrder = existingCategories.reduce((max, row) => Math.max(max, Number(row.sort_order ?? 0)), -1) + 1;
		for (const row of existingCategories) {
			categoryTermGroups.set(row.slug, row.translation_group ?? row.id);
		}
		for (const term of categorySeed?.terms ?? []) {
			if (categoryTermGroups.has(term.slug)) continue;
			const id = createId();
			await trx.insertInto("taxonomies").values({
				id,
				name: "category",
				slug: term.slug,
				label: term.label,
				parent_id: null,
				data: null,
				locale: "en",
				translation_group: id,
				sort_order: nextSortOrder++,
			}).execute();
			categoryTermGroups.set(term.slug, id);
		}

		const { items: existingPosts } = await content.findMany(postsDefinition.slug, { limit: 500 });
		const existingPostSlugs = new Set(existingPosts.map(({ slug }) => slug).filter(Boolean));

		// Preserve any custom published_on dates in native publishedAt before dropping published_on.
		if (hasLegacyPublishedOn) {
			for (const post of existingPosts) {
				const nativeIso = toPublishedIso(post.data.published_on);
				if (nativeIso && nativeIso !== post.publishedAt) {
					await content.update(postsDefinition.slug, post.id, { publishedAt: nativeIso });
				}
			}
		}

		// Unpublish the default starter post if it is still published.
		const starterWelcome = existingPosts.find(({ slug, status }) => slug === "welcome" && status === "published");
		if (starterWelcome) {
			await content.update(postsDefinition.slug, starterWelcome.id, { status: "draft" });
		}

		if (await trxRegistry.getCollection("lab_news")) {
			const { items: newsItems } = await content.findMany("lab_news", { limit: 500 });
			for (const source of newsItems) {
				if (source.slug && existingPostSlugs.has(source.slug)) continue;
				const { summary, published_on, ...details } = source.data;
				const data = Object.fromEntries(postsDefinition.fields
					.filter(({ slug }) => details[slug] != null)
					.map(({ slug }) => [slug, details[slug]]));
				const created = await content.create({
					type: postsDefinition.slug,
					slug: source.slug ?? undefined,
					locale: source.locale,
					status: source.status === "published" ? "published" : "draft",
					authorId: source.authorId ?? undefined,
					createdAt: source.createdAt,
					publishedAt: toPublishedIso(published_on, source.publishedAt),
					data: {
						...data,
						...(summary != null ? { excerpt: summary } : {}),
					},
				});

				const categorySlugs = defaultCategoryBySlug.get(source.slug) ?? (categoryTermGroups.has("updates") ? ["updates"] : []);
				for (const slug of categorySlugs) {
					const groupId = categoryTermGroups.get(slug);
					if (!groupId) continue;
					await trx.insertInto("content_taxonomies")
						.values({
							collection: postsDefinition.slug,
							entry_id: created.translationGroup ?? created.id,
							taxonomy_id: groupId,
						})
						.onConflict((oc) => oc.doNothing())
						.execute();
				}

				if (source.slug) existingPostSlugs.add(source.slug);
			}
			await trx.updateTable("_emdash_collections").set({ hidden: 1 }).where("slug", "=", "lab_news").execute();
		}
	});

	if (hasLegacyPublishedOn) {
		await registry.deleteField(postsDefinition.slug, "published_on");
	}

	console.log("Lab News to Posts migration complete.");
} finally {
	await db.destroy();
}
