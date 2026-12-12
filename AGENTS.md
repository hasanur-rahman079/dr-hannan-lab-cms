# Repository Guidelines

## Project Structure & Module Organization

This academic lab site uses Astro for server-rendered pages and EmDash for content management. Routes live in `src/pages/`, including the homepage, posts, categories, and tags. Dynamic routes use Astro's `[slug].astro` convention. Shared layouts live in `src/layouts/` and TypeScript helpers in `src/utils/`. EmDash live collections are configured in `src/live.config.ts`. Collection definitions and starter records live in `seed/seed.json`. CMS-uploaded media is stored locally in `uploads/`.

## Reuse Across Professor Sites

Keep this repository usable as a starter that any lab can clone and deploy with its own database, media storage, and admin access. Make routine content editable in EmDash, including professor profiles, research areas, publications, projects, lab members, news, and site branding. When adding lab-specific information, expose it in the CMS so lab owners can update it without editing source files. Labs can customize Astro layouts, components, and styles to suit their preferences. Keep the EmDash schemas and admin workflows reusable, and preserve compatibility with existing content when changing shared schemas.

## Build, Test, and Development Commands

Use Node.js 22.23.4 or newer. This repository uses pnpm. The README documents the local setup.

- `pnpm install` installs dependencies.
- `pnpm dev` starts the Astro development server.
- `pnpm typecheck` runs Astro's diagnostic checks.
- `pnpm build` builds the server-rendered site.
- `pnpm preview` previews the build locally.
- `pnpm start` runs the built standalone Node.js server.

## Coding Style & Naming Conventions

Match indentation in the file you edit. The homepage uses two spaces and shared TypeScript helpers use tabs. Follow existing double-quoted imports, camelCase variables and functions, PascalCase types, and kebab-case helper filenames such as `site-identity.ts`. Preserve the snake_case identifiers used in EmDash collection lookups. Run `pnpm typecheck` before submitting changes.

## Testing Guidelines

Use Vitest for automated tests. Vitest still needs to be configured in this repository. Name test files `*.test.ts` and run `pnpm exec vitest run` once Vitest is installed. Run type checks and a production build, then exercise the affected pages locally. For CMS query or seed changes, check the homepage with seeded content and with missing entries.

## Contributor Skills

- Use Google’s **Modern Web Guidance** (`modern-web-guidance:modern-web-guidance`) before working on HTML, CSS, or browser-side JavaScript.
- Use **Taste** when designing or revising the frontend. Install it with `npx skills add Leonxlnx/taste-skill`. Give the lab site a visual identity that fits its academic audience and content. Avoid generic layouts and decorative filler.
- Use **Humanizer** (`humanizer:humanizer`) for all content writing and editing. Keep the professor’s and lab’s copy clear and natural. Preserve verified names, affiliations, and research claims.
- Use **Ponytail** (`engineering-suite-ponytail:ponytail`) for implementation decisions and code reviews. Prefer the simplest solution that meets the requirements and reuse existing code where it fits.

## Commit & Pull Request Guidelines

Use short, imperative commit subjects. Recent history includes `feat: scaffold reusable professor site CMS` and `docs: add environment template and development guide`. In pull requests, summarize the change, record verification, link related issues when available, and include screenshots for visual changes.

## Local Configuration

For a fresh setup, copy `.env.example` to `.env` and generate a unique `EMDASH_ENCRYPTION_KEY` with `openssl rand -hex 32`. Keep `.env`, local SQLite files, and uploaded media out of commits. Verify academic profile details before adding them to the seed.
