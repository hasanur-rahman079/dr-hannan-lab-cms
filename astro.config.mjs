import node from "@astrojs/node";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import emdash, { local } from "emdash/astro";
import { sqlite } from "emdash/db";
import { fileURLToPath } from "node:url";

export default defineConfig({
	output: "server",
	adapter: node({
		mode: "standalone",
	}),
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	integrations: [
		react(),
		emdash({
			plugins: [{
				id: "publication-import",
				version: "1.0.0",
				entrypoint: fileURLToPath(new URL("./src/plugins/publication-import.ts", import.meta.url)),
			}, {
				id: "nightly-orcid-import",
				version: "1.0.0",
				entrypoint: fileURLToPath(new URL("./src/plugins/nightly-orcid-import.ts", import.meta.url)),
			}, {
				id: "scholar-metrics",
				version: "1.0.0",
				entrypoint: fileURLToPath(new URL("./src/plugins/scholar-metrics.ts", import.meta.url)),
			}, {
				id: "collaborator-import",
				version: "1.0.0",
				entrypoint: fileURLToPath(new URL("./src/plugins/collaborator-import.ts", import.meta.url)),
			}, {
				id: "member-import",
				version: "1.0.0",
				entrypoint: fileURLToPath(new URL("./src/plugins/member-import.ts", import.meta.url)),
			}],
			database: sqlite({ url: "file:./data.db" }),
			storage: local({
				directory: "./uploads",
				baseUrl: "/_emdash/api/media/file",
			}),
		}),
	],
	devToolbar: { enabled: false },
});
