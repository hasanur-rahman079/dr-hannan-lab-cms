# Professor Dr. Hanan Lab CMS

An academic profile and laboratory website built with Astro and EmDash. This is the first site on a reusable CMS foundation intended for professor websites with different frontend designs.

## Project status

- First site: Professor Dr. Md. Abdul Hannan, Department of Biochemistry and Molecular Biology, Bangladesh Agricultural University.
- The profile and five research interests come from the supplied Google Scholar profile.
- Google Scholar: https://scholar.google.com/citations?hl=en&user=-hsEFR0AAAAJ
- No biography, email address, publication records, projects, or lab members are invented; add verified details through the CMS.

## Requirements

- Node.js 22.23.4 or newer. The current build was verified with Node.js 22.23.5.
- pnpm
- Git

## Run locally

1. Install dependencies:

       pnpm install --frozen-lockfile

2. Create a local environment file:

       cp .env.example .env
       pnpm exec emdash secrets generate

3. Copy the generated `emdash_enc_v1_` value into `EMDASH_ENCRYPTION_KEY` in `.env`. Use a separate key for each environment and keep it with your backups to recover encrypted plugin settings.

4. Start the development server:

       pnpm dev

Astro prints the local URL in the terminal. Open the EmDash admin interface from the site’s generated admin route to edit content.

## Commands

- `pnpm dev` starts the Astro development server.
- `pnpm typecheck` runs Astro’s type checks.
- `pnpm build` builds the server-rendered site.
- `pnpm preview` previews the build locally.
- `pnpm start` runs the standalone Node.js server after building.

## CMS content

The EmDash seed file defines these collections:

- Posts (News, Categories & Tags)
- Pages (Custom pages at `/{slug}`)
- Research Areas
- Publications
- Research Projects
- Lab Members
- Lab Collaborators

The FBBL seed includes branding, Professor Hannan’s profile, research areas, projects, selected publications, news, and collaborators. Edit the lab name and introduction in EmDash Site Settings using the title and tagline fields. The public directory pages display published entries from their corresponding collections. Manage both current members and alumni in **Lab Members** using the **Lab status** field (`Active` or `Alumni`), which also appears as a column in the Lab Members list.

Edit the professor's profile under **Lab Members**. Mark one published member as **Principal investigator** to feature them on the homepage and People page and use their ORCID for publication imports. Use the rich-text **Biography** field for the lead profile and drag **Education** rows into the order you want them displayed.

For an existing SQLite site, run `node scripts/migrate-professor-profile.mjs ./data.db` before deploying the new profile pages. It adds the Lab Members fields, copies the existing professor profile, and hides **Professor Profiles** from the sidebar while keeping the old entry in the database. If the old collection has several entries, select the lead investigator in Lab Members and rerun the migration.

To consolidate **Lab Alumni** into **Lab Members** on an existing SQLite site, run `node scripts/migrate-lab-members-status.mjs ./data.db`. It adds **Lab status** (`Active` / `Alumni`) and optional alumni fields to **Lab Members**, configures the list columns (`Role` and `Lab status`), backfills existing members as `Active`, copies any **Lab Alumni** entries as `Alumni`, and hides **Lab Alumni** from the sidebar.

Open **Google Scholar metrics** below **Import publications** in the sidebar. The page shows the saved totals, last successful update, and citations by year. Select **Open Scholar settings** to save a **SerpApi key**, then select **Refresh now** on the metrics page or in the published investigator's Lab Members editor. EmDash encrypts the key using `EMDASH_ENCRYPTION_KEY`.

The nightly job runs at 02:15 Bangladesh time (20:15 UTC) using the published investigator's Google Scholar URL. The People page shows citations, h-index, i10-index, and citations by year from the last successful refresh.

Write the preview in Short description for a research area or Summary for a project. Use Details for the full rich-text entry. The Research page lists all published areas and projects, each with its own detail page. The homepage highlights the first three areas by display order.

Manage lab news and updates under **Posts** in EmDash (using Categories and Tags, shown directly in the Posts list). Use **Excerpt** for the listing summary, **Content** for the full story, and **Related link** for external coverage. The public `/posts` and `/posts/[slug]` pages (as well as `/category/[slug]` and `/tag/[slug]`) display published posts, and `/news` redirects to `/posts`.

Create standalone general pages (such as *Lab Facilities*, *Join the Lab*, or *Resources*) under **Pages** in EmDash. Published pages are served at `/{slug}` and automatically appear in the header **More** dropdown (in **Display order**) whenever **Show in More menu** is enabled; uncheck **Show in More menu** to keep a published page unlisted by URL only.

To add the custom **Pages** navigation fields on an existing SQLite site, run `node scripts/migrate-pages-nav.mjs ./data.db`. It adds `summary`, `show_in_nav`, and `display_order` to **Pages**, shows **Show in More menu** in the Pages list, backfills existing pages, and unpublishes the starter `about` placeholder if unmodified.

To consolidate **Lab News** into **Posts** on an existing SQLite site, run `node scripts/migrate-lab-news-to-posts.mjs ./data.db`. It adds the optional `link_url` field to **Posts**, sets `dateField` to native `publishedAt`, creates any missing starter categories, migrates **Lab News** entries into **Posts** (preserving `published_on` in `publishedAt`), removes any leftover `published_on` field on **Posts**, unpublishes the starter `welcome` post if still published, and hides **Lab News** from the sidebar.

In EmDash, open **Publications** and select **Import publications** beside **Add New**. Enter a DOI to create one draft, or use the ORCID iD from the published professor profile to import a bibliography. Run the ORCID import again to find new works. Imported records are drafts until an editor publishes them. Existing citations are skipped, and the editor checks for an existing DOI or serial number when saving. The importer assigns the next available serial number, which you can edit. ISSN identifies the journal and can repeat across publications. You can also open the importer from the sidebar.

The toolbar button is added through a pnpm patch for `@emdash-cms/admin` 1.7.1. Recheck the Publications toolbar and import dialog when upgrading EmDash.

Crossref and DataCite supply citation details for DOI records when available. ORCID supplies public works and can include citations without a DOI. If a source supplies only the year, the full date stays blank. The DOI link and journal landing page URL are stored independently.

**Nightly ORCID import** runs at 02:00 Bangladesh time (20:00 UTC). It uses the ORCID iD in the published professor profile and automatically publishes new works to the website. The first run looks back 24 hours. Later runs pick up where the previous check left off and skip citations already in EmDash. If publishing fails, the job retries that draft on its next run as long as nobody has edited it. You can correct an imported citation under **Publications** in EmDash and publish the change.

Keep the Node server running for EmDash to run the job on schedule. To pause automatic imports, disable **Nightly ORCID import** under **Plugins**. The manual importer is managed separately.

For an existing database, run `pnpm exec emdash seed seed/seed.json --no-content` to add missing directory collections while preserving existing content and schema definitions. Add `image` (Image) to Research Areas if that field is absent.

To enable publication imports on an existing database, add these optional fields to Publications in EmDash Content Types:

| Field key | Label | Type |
| --- | --- | --- |
| `serial_number` | Serial number | Integer |
| `publication_date` | Published date (YYYY-MM-DD) | Text (single line) |
| `volume` | Volume | Text (single line) |
| `issue` | Issue | Text (single line) |
| `pages` | Pages or article number | Text (single line) |
| `journal_url` | Journal landing page URL | URL |
| `issn` | Journal ISSN | Text (single line) |

To enable research detail editing on an existing database, add the `details` (Rich Text) field to both research collections and set their URL patterns to `/research/areas/{slug}` and `/research/projects/{slug}` respectively. Enable drafts, revisions, and preview in both collections for the editor preview workflow.

On older FBBL installations, unpublish the former related-interest entries (`research-1` through `research-5`) if they are still published.

## Reuse for other professors

Reuse the CMS collections and admin foundation, then give each professor a frontend theme that matches their design choice. The current implementation assumes one reusable codebase and schema with isolated content per professor deployment. It is not yet a multi-tenant hosting setup; record the tenant and deployment decision before onboarding another professor.

## Storage and deployment

The starter is configured for a standalone Node.js server, SQLite database at data.db, and local media under uploads/. These local paths are suitable for development and must be persisted and backed up if used in a deployment. Before production, choose the database and media storage strategy, configure durable backups, and isolate each professor’s admin access and content. Do not deploy the same local SQLite file on ephemeral storage.

## Environment and generated files

Copy .env.example to .env and generate a unique key for each environment. Never commit .env or share its value. The repository ignores .env, local databases, uploads, build output, and node_modules; .env.example is safe to commit because it contains no secret.
