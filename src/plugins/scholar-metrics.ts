import type { Block, BlockResponse } from "@emdash-cms/blocks";
import { definePlugin, definePluginRoute } from "emdash";
import type { PluginContext, RouteContext } from "emdash";
import { findPrincipalInvestigator } from "../utils/principal-investigator";
import { getScholarAuthorId, scholarPluginId, scholarSnapshotKey } from "../utils/scholar-metrics";
import type { ScholarMetrics } from "../utils/scholar-metrics";

const task = "refresh-scholar-metrics";
const page = "/overview";
const panelRoute = "editor/scholar-metrics";
const keySetting = "serpApiKey";
const number = new Intl.NumberFormat("en");
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka" });

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseMetrics(payload: { cited_by?: {
	table?: Array<Record<string, { all?: unknown }>>;
	graph?: Array<{ year?: unknown; citations?: unknown }>;
} }): ScholarMetrics {
	const results = payload.cited_by;
	const table = Array.isArray(results?.table) ? results.table : [];
	const allTime = (metric: string) => table.find((row) => row?.[metric])?.[metric]?.all;
	const citations = allTime("citations");
	const hIndex = allTime("h_index");
	const i10Index = allTime("i10_index");
	if (!isCount(citations) || !isCount(hIndex) || !isCount(i10Index) || !Array.isArray(results?.graph)) {
		throw new Error("SerpApi did not return complete Scholar metrics.");
	}
	const years = new Map<number, number>();
	for (const row of results.graph) {
		if (!row || !isCount(row.year) || row.year < 1000 || row.year > 9999 || !isCount(row.citations)) {
			throw new Error("SerpApi returned an invalid yearly citation count.");
		}
		years.set(row.year, row.citations);
	}
	const yearly = [...years].sort(([a], [b]) => a - b).map(([year, citations]) => ({ year, citations }));
	return { citations, hIndex, i10Index, yearly, updatedAt: new Date().toISOString() };
}

async function refreshScholarMetrics(http: NonNullable<PluginContext["http"]>, id: string, apiKey: string) {
	const url = new URL("https://serpapi.com/search.json");
	url.search = new URLSearchParams({ engine: "google_scholar_author", author_id: id, api_key: apiKey }).toString();
	try {
		const response = await http.fetch(url.href, { redirect: "error", signal: AbortSignal.timeout(12_000) });
		if (!response.ok) throw new Error("SerpApi request failed.");
		return parseMetrics(await response.json());
	} catch {
		// Provider and network errors may contain the URL with the API key.
		throw new Error("Google Scholar metrics could not be refreshed.");
	}
}

function dashboardMetrics(metrics: ScholarMetrics): Block[] {
	const blocks: Block[] = [{ type: "stats", items: [
		{ label: "Total citations", value: number.format(metrics.citations) },
		{ label: "h-index", value: number.format(metrics.hIndex) },
		{ label: "i10-index", value: number.format(metrics.i10Index) },
	] }, {
		type: "context", text: `Last updated ${date.format(new Date(metrics.updatedAt))} (Bangladesh time)`,
	}];
	if (!metrics.yearly.length) return blocks;

	blocks.push({
		type: "header", text: "Citations by year",
	}, {
		type: "chart",
		config: {
			chart_type: "custom",
			height: 280,
			options: {
				aria: { enabled: true },
				grid: { left: 58, right: 16, top: 20, bottom: 32 },
				tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
				xAxis: { type: "category", data: metrics.yearly.map(({ year }) => String(year)) },
				yAxis: { type: "value", minInterval: 1 },
				series: [{ type: "bar", name: "Citations", data: metrics.yearly.map(({ citations }) => citations), barMaxWidth: 48 }],
			},
		},
	}, {
		type: "accordion",
		label: "View yearly counts",
		blocks: [{ type: "table", page_action_id: "yearly-citations", columns: [
			{ key: "year", label: "Year", sortable: true },
			{ key: "citations", label: "Citations", format: "number", sortable: true },
		], rows: metrics.yearly }],
	});
	return blocks;
}

export function createPlugin() {
	const inFlight = new Map<string, Promise<ScholarMetrics>>();
	function refresh(ctx: PluginContext, id: string, apiKey: string) {
		const pending = inFlight.get(id);
		if (pending) return pending;
		if (!ctx.http) throw new Error("Google Scholar requests are unavailable.");
		const request = refreshScholarMetrics(ctx.http, id, apiKey).then(async (metrics) => {
			await ctx.kv.set(scholarSnapshotKey(id), metrics);
			return metrics;
		}).finally(() => inFlight.delete(id));
		inFlight.set(id, request);
		return request;
	}

	async function showMetrics(ctx: RouteContext, view: "dashboard" | "panel"): Promise<BlockResponse> {
		if (!ctx.content) return { blocks: [] };
		const interaction = ctx.input as { type?: string; action_id?: string; page?: string } | null;
		const isDashboard = view === "dashboard";
		if (isDashboard ? ctx.ui?.surface !== "admin-page" || interaction?.page !== page : ctx.ui?.surface !== "content-editor-panel") {
			return { blocks: [] };
		}
		const refreshRequested = interaction?.type === "block_action" && interaction.action_id === "refresh";
		if (!refreshRequested && interaction?.type !== (isDashboard ? "page_load" : "panel_load")) return { blocks: [] };
		const profile = await findPrincipalInvestigator(ctx.content, ctx.schema);
		if (!profile || (!isDashboard && profile.id !== ctx.ui?.entry?.id)) {
			return { blocks: [{ type: "section", text: isDashboard
				? "Mark one published Lab Member as the principal investigator to see their Scholar metrics."
				: "Scholar metrics are available for the published principal investigator." }] };
		}
		const id = getScholarAuthorId(profile.data.scholar_url);
		if (!id) return { blocks: [{ type: "section", text: "Add a Google Scholar profile URL and publish the profile." }] };

		let metrics = await ctx.kv.get<ScholarMetrics>(scholarSnapshotKey(id));
		const blocks: Block[] = [];
		let apiKey: string | null = null;
		try {
			apiKey = await ctx.settings.get<string>(keySetting);
		} catch {
			blocks.push({ type: "banner", variant: "error", title: "EmDash could not read the SerpApi key." });
		}
		if (apiKey && refreshRequested) {
			try {
				metrics = await refresh(ctx, id, apiKey);
				blocks.push({ type: "banner", variant: "default", title: "Scholar metrics updated." });
			} catch {
				blocks.push({ type: "banner", variant: "error", title: "Scholar metrics could not be refreshed.", description: "Check the SerpApi key and account quota, then try again." });
			}
		}
		if (isDashboard && metrics) {
			blocks.push(...dashboardMetrics(metrics));
		} else if (metrics) {
			blocks.push({ type: "fields", fields: [
				{ label: "Total citations", value: number.format(metrics.citations) },
				{ label: "h-index", value: number.format(metrics.hIndex) },
				{ label: "i10-index", value: number.format(metrics.i10Index) },
				{ label: "Last updated (Bangladesh time)", value: date.format(new Date(metrics.updatedAt)) },
			] });
		} else if (apiKey) {
			blocks.push({ type: "section", text: "Scholar metrics have yet to be fetched." });
		}
		if (!apiKey) {
			blocks.push({ type: "section", text: "A site administrator can save or replace the SerpApi key in plugin settings." });
		}
		const controls: Extract<Block, { type: "actions" }> = { type: "actions", elements: [
			{ type: "link", label: "Open Scholar settings", target: { kind: "plugin-settings" } },
		] };
		if (apiKey) controls.elements.unshift({ type: "button", action_id: "refresh", label: "Refresh now", style: "primary" });
		if (isDashboard) {
			blocks.unshift({ type: "section", text: typeof profile.data.name === "string" ? profile.data.name : "Principal investigator" }, controls);
		} else {
			blocks.push(controls);
		}
		return { blocks };
	}

	return definePlugin({
		id: scholarPluginId,
		version: "1.0.0",
		displayName: "Google Scholar metrics",
		capabilities: ["content:read", "schema:read", "network:request"],
		allowedHosts: ["serpapi.com"],
		admin: {
			pages: [{ path: page, label: "Google Scholar metrics", icon: "chart-line" }],
			settingsSchema: {
				[keySetting]: { type: "secret", label: "SerpApi key", description: "Used to refresh Google Scholar metrics for the principal investigator." },
			},
			editorPanels: [{ id: "scholar-metrics", title: "Scholar metrics", route: panelRoute, collections: ["lab_members"] }],
		},
		routes: {
			admin: definePluginRoute({
				methods: ["POST"],
				permission: "content:edit_own",
				request: { body: "json", maxBytes: 4096 },
				handler: (ctx) => showMetrics(ctx, "dashboard"),
			}),
			[panelRoute]: definePluginRoute({
				methods: ["POST"],
				permission: "content:edit_own",
				request: { body: "json", maxBytes: 4096 },
				handler: (ctx) => showMetrics(ctx, "panel"),
			}),
		},
		hooks: {
			async "plugin:activate"(_event, { cron }) {
				await cron?.schedule(task, { schedule: "15 20 * * *" });
			},
			cron: {
				timeout: 20_000,
				async handler(event, ctx) {
					if (event.name !== task || !ctx.content) return;
					const apiKey = await ctx.settings.get<string>(keySetting);
					if (!apiKey) return;
					const profile = await findPrincipalInvestigator(ctx.content, ctx.schema);
					const id = getScholarAuthorId(profile?.data.scholar_url);
					if (!id) return;
					const metrics = await refresh(ctx, id, apiKey);
					ctx.log.info("Google Scholar metrics refreshed", { years: metrics.yearly.length });
				},
			},
		},
	});
}
