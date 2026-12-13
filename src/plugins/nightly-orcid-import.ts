import { definePlugin } from "emdash";
import type { PluginContentItem } from "emdash";
import { getProfileOrcid, hasPublicationSchema, lastNightlySyncKey, nightlyOrcidPluginId, saveDrafts } from "./publication-import";
import { fetchOrcid } from "./publication-metadata";

const task = "sync-orcid";
const day = 24 * 60 * 60 * 1000;
type PendingDraft = Pick<PluginContentItem, "id" | "version" | "draftRevisionId" | "updatedAt">;

export function createPlugin() {
	return definePlugin({
		id: nightlyOrcidPluginId,
		version: "1.0.0",
		displayName: "Nightly ORCID import",
		capabilities: ["content:write", "content:publish", "network:request", "schema:read"],
		allowedHosts: ["api.crossref.org", "api.datacite.org", "pub.orcid.org"],
		hooks: {
			async "plugin:activate"(_event, { cron }) {
				// EmDash uses UTC. 20:00 UTC is 02:00 the next day in Dhaka.
				await cron?.schedule(task, { schedule: "0 20 * * *" });
			},
			cron: {
				timeout: 120_000,
				async handler(event, { content, schema, http, kv, log }) {
					if (event.name !== task || !content?.create || !content.getVersioned || !content.publish || !schema || !http) return;
					const orcid = await getProfileOrcid(content, schema);
					if (!orcid) return;

					const startedAt = Date.now();
					const key = `last-check:${orcid}`;
					const previousCheck = await kv.get<number>(key);
					const since = previousCheck ?? Math.min(startedAt, Date.parse(event.scheduledAt)) - day;
					// Keep the first run's lower bound even if fetching or saving fails.
					if (previousCheck === null) await kv.set(key, since);
					if (!await hasPublicationSchema(schema)) {
						log.warn("Nightly ORCID import needs the publication fields listed in the README.");
						return;
					}

					const { citations, skipped, sourceWarnings } = await fetchOrcid(http.fetch, orcid, since);
					const { added, duplicates, failed } = await saveDrafts(content, citations);
					const pendingKey = `pending-publication:${orcid}`;
					const pending = await kv.get<PendingDraft[]>(pendingKey) ?? [];
					pending.push(...added.map(({ id, version, draftRevisionId, updatedAt }) => ({ id, version, draftRevisionId, updatedAt })));
					if (added.length) await kv.set(pendingKey, pending);
					if (!failed) await kv.set(key, startedAt);

					let published = 0;
					const retry: PendingDraft[] = [];
					for (const draft of pending) {
						try {
							const current = await content.getVersioned("publications", draft.id);
							// Only publish the original draft created by the job.
							if (!current || current.item.status !== "draft" || current.item.version !== draft.version ||
								current.item.draftRevisionId !== draft.draftRevisionId || current.item.updatedAt !== draft.updatedAt) continue;
							await content.publish("publications", draft.id, { _rev: current._rev });
							published++;
						} catch (error) {
							retry.push(draft);
							log.warn("Nightly ORCID draft could not be published", { id: draft.id, error: error instanceof Error ? error.message : String(error) });
						}
					}
					if (pending.length) {
						if (retry.length) await kv.set(pendingKey, retry);
						else await kv.delete(pendingKey);
					}
					log.info("Nightly ORCID import finished", { published, duplicates: duplicates.length, skipped, sourceWarnings, pending: retry.length, failed });
					if (failed || retry.length) throw new Error("Some publications could not be imported or published. The next run will retry them.");
					await kv.set(lastNightlySyncKey(orcid), new Date().toISOString());
				},
			},
		},
	});
}
