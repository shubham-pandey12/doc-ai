# AI Usage

This record describes how AI tools were used to build ViralLens Docs: coding agents for implementation and review, and design tools for the UI. Every change was reviewed, tested with `npm test`, and checked in the running app before it was committed.

## Coding agents

- **Claude Code** and **OpenAI Codex** wrote and refactored most of the backend, frontend and tests from written task briefs. Each change was reviewed against the diff and the test suite before commit; when an agent's report and the code disagreed, the code was treated as the source of truth.
- The final cleanup (removing the old schema migration and legacy chat fields, then reorganising these docs) was done in reviewed phases: one agent made the change, a second reviewed the diff and re-ran the checks.

## Main prompts

Project-wide rules for the agents are in [CLAUDE.md](../CLAUDE.md). The final cleanup was run as phased task briefs: one agent did the work, a second reviewed the diff, re-ran the checks and committed. Condensed versions of those briefs:

- **Phase 1, remove old code.** "Remove all schema migration and repair logic from `db.ts`, keep `createSchema()` and the re-index on embedding or chunker changes. Delete the migration test and its v4 fixture. Remove legacy citation fields. Run knip and remove unused exports. Don't change behavior. Verify with tests, typecheck, lint, build and a fresh `npm start`; report what you kept and why."
- **Phase 2, documentation.** "Move the docs into `docs/` with `git mv`. Every fact must come from the current code: read the source before writing. Document every route and every environment variable from the code, not the old docs. Report anything in the old docs that was wrong."
- **Phase 3, readability.** "Split the 1,000-line chat page, the documents page and the API test file into components, hooks and suites. Replace `console.*` with a leveled logger and remove `any`. Behavior, UI text and CSS classes must not change; the test count must stay at 111."
- **Final audit.** "Check every requirement in the brief against the code, then run the app against a fresh database: two users, upload, cited answers, follow-ups, an injected instruction inside a document, replacement, deletion."

## UI design work

- **Google Antigravity** helped audit the existing interface, prepare the redesign, implement React and Tailwind changes, and run browser and API checks.
- **Google Stitch** was used through its MCP integration to generate three design concepts. Concept B guided the chat workspace, document library, authentication screens and landing page. The archived design notes identify Stitch project `projects/10326272347858608033` and the selected screens. The app interface was implemented in the repository's Next.js components.
- **Stitch skills and Chrome DevTools automation** supported the design workflow and browser checks. The redesign record names `stitch-design`, `stitch-build` and `stitch-utilities`. Stitch credentials were kept outside the repository.

The repository's archived design and implementation notes are in commit `d7a296d`. The authentication, document and chat interfaces can be traced in the [frontend source](../frontend/src/).


## Redesign brief

The brief asked for a UI audit, three design concepts, selection of a direction, incremental implementation, and browser and regression verification. It required preserving the Next.js, TypeScript, Tailwind, Express and SQLite stack and the existing authentication, document chat, per-user isolation, replacement and deletion behavior. Proposed interface controls had to reflect the backend contract.

## Mistakes caught during the work

- **A fallback model that did not exist.** The AI-written default for `GEMINI_FALLBACK_MODELS` was `gemini-flash-lite-latest`. That alias exists on Gemini's v1beta API but not on v1, which the SDK calls. Fake-provider tests can't see this. The final live audit asked a dozen questions on a free key, hit the quota (429), and the fallback returned 404, so the user saw "AI service unavailable" instead of an answer from the next model. The server log showed the 404, the model list from the v1 API confirmed it, and the default became `gemini-3.1-flash-lite,gemini-3.5-flash`.

- **Unsupported controls in the design mockups.** Stitch proposed settings and history navigation, a password-reset link, and confidence and retrieval-score badges. The redesign review compared these elements with the routes and excluded unsupported controls from the implementation. The current contract is documented in the [API reference](API.md).
- **Stalled connectivity check on Windows.** The redesign record notes that a PowerShell request to the Stitch endpoint stalled. The check was retried using Node.js `fetch`.
- **Duplicate development servers.** The redesign record notes that an earlier server instance held the development ports, causing `EADDRINUSE`. The check was rerun with one server instance.

## Verification during development

The redesign record describes a production build and browser checks of the landing, authentication, chat and document pages. It records checks of the password toggle, confirmation dialog, citation inspector and mobile drawer at desktop and narrow widths. The current automated suite covers authentication, document ingestion, cited answers, replacement, deletion and cross-user isolation. [Evaluation](EVALUATION.md)

## Database review

An earlier AI-written SQLite migration renamed `documents` before rebuilding it. SQLite repointed the chunk foreign key at the renamed table. After that table was dropped, deleting a document could leave its chunks behind. Fresh-database tests missed the issue and a review caught it. The earlier fix added migration-specific repairs and tests. The current assignment starts with a fresh schema and has removed that upgrade path. [Architecture](ARCHITECTURE.md#data-model)
