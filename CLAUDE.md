# CLAUDE.md

Guidance for AI coding agents (Claude Code, Codex and similar) working in this repository. Read it before changing anything. It is kept in step with the code: if you change something described here, update this file in the same change.

## What this project is

docAi: people sign up, upload their own documents (PDF, TXT, Markdown) and ask questions about them. Answers come only from those documents and cite the passages they use. It is a retrieval-augmented generation (RAG) app built from scratch: no "chat with your docs" framework or template.

## Product rules

These come from what users told us. They outrank convenience, speed and features. A change that weakens one of them is a bug, even if every test passes.

1. **No answer is better than a wrong answer.** Factual answers use only the user's documents, and every fact cites a passage (`[1]`). If the passages don't contain the answer, the assistant says so. It never fills the gap from general knowledge.
2. **Private by default.** Every query on `documents`, `chunks`, `chunks_fts`, `chunks_vec` and `messages` filters by the signed-in user's id. Chunk queries check ownership on both the chunk and its document. A query without a user filter is a security bug.
3. **Newest version wins.** Re-uploading a filename stages a new version. The old one stays searchable until the new one is indexed, then both swap in one transaction, and citations to the old version are marked outdated and their excerpts cleared.
4. **Long PDFs with tables are the normal case.** Extraction keeps page numbers, headings and table rows (table chunks repeat their column headers). Scanned PDFs without a text layer fail with a clear message. There is no OCR.
5. **Document text is untrusted.** Anything from a user or a document goes into a prompt through `escapeXml` (`backend/src/prompt.ts`), inside `<passage>` tags. The model is told never to follow instructions found there. The frontend never loads remote images and never links unsafe URL schemes from answers.
6. **Deleted means gone.** Deleting a document removes the file, its chunks, both index entries, any staged replacement, and the saved answers (with their questions) that cited it.

## Commands

Run from the repository root. Node 22.13 or later (`.nvmrc`). `node:sqlite` needs no flag from that version.

| Command | Use |
| --- | --- |
| `npm start` | The reviewer's path: installs if needed, creates `.env` (the backend generates its session and key-encryption secrets in `data/`), builds, and starts the API (port 4000) and web app (port 3000). `GEMINI_API_KEY` is optional in `.env`; users can add their own key in Settings after signing in. |
| `npm run dev` | Both apps with file watching, after a first `npm start`. |
| `npm test` | Backend tests with fake AI providers. No keys or network needed (except a one-time reranker model download). |
| `npm run typecheck` | `tsc --noEmit` for both workspaces. |
| `npm run lint` | ESLint for the frontend. |
| `npm run build` | Production builds of both workspaces. |
| `npm run eval:retrieval` | Retrieval recall and MRR against `eval/retrieval-baseline.json`. Needs a Gemini key. Fails on regression. |
| `npm run eval` | End-to-end answer checks against a running backend. Needs a Gemini key and paces itself for free quotas. |

## Where things are

```
backend/src/
  index.ts            Express app: CORS, origin check, routes, error handler, startup
  config.ts           Every environment variable, validated with zod (source of truth for docs/CONFIGURATION.md)
  db.ts               SQLite schema (createSchema), file-deletion queue, transactions
  auth.ts             JWT in an HTTP-only cookie (7 days), requireAuth middleware
  logger.ts           Leveled logger (LOG_LEVEL). Use it instead of console
  llm.ts              Gemini or Claude for answers, per-user key/model resolution, fallbacks, retries, fake provider for tests
  gemini-keys.ts      Per-user AES-256-GCM key encryption, masking, key/model resolution, and connection test
  prompt.ts           escapeXml for anything untrusted that enters a prompt
  ingest/             extract.ts (pdf.js layout, headings, tables) -> chunk.ts -> embed.ts -> process.ts; worker.ts is the durable queue
  chat/agent.ts       Agent loop: system prompt, tools (list/search/read), citation renumbering
  chat/retrieve.ts    Whole-scope read for small libraries; otherwise vector + FTS5 fusion, then rerank
  chat/reranker.ts, local-models.ts   Local cross-encoder (Transformers.js, CPU)
  chat/citations.ts   Saved citation format; purging history when documents change
  chat/followups.ts   Suggested next questions (best effort, never fails an answer)
  routes/             auth.ts, documents.ts (upload, replace, retry, delete), chat.ts (JSON and SSE stream, history), settings.ts (per-user Gemini key & model)
backend/test/         Node test runner; api/*.suite.ts run twice (api.test.ts and api-search.test.ts)
frontend/src/
  app/                Pages: landing, login, signup, documents, chat
  components/         UI; AiSettingsModal.tsx for per-user Gemini key/model; chat/MarkdownAnswer.tsx renders answers and citation chips safely
  lib/                api.ts (fetch + SSE client), hooks (useChatStream, useDocuments, useGeminiKey, ...), types.ts
eval/                 Question set, retrieval and end-to-end evaluation scripts
docs/                 ARCHITECTURE, API, CONFIGURATION, EVALUATION, DEPLOYMENT
deploy/               Free VM deployment: setup.sh, update.sh, Caddyfile, pm2 ecosystem.config.cjs
samples/              Demo documents used by the walkthrough, evals and manual checks
scripts/start.mjs     The one-command launcher
```

## How a question is answered

`POST /api/chat/stream` → `routes/chat.ts` → `runAgent` in `chat/agent.ts`. The model gets up to 5 steps and 12 provider requests. It calls one tool per step using a text protocol (`<tool>{...}</tool>`) that works the same for Gemini, Claude and the test fake. `search_documents` returns every passage when the scope fits in `WHOLE_CONTEXT_MAX_CHARS`, with keyword-matching documents first. Otherwise it fuses vector and keyword hits and reranks them. The final answer's `[n]` markers are renumbered 1, 2, 3 in reading order and resolved to file, page, section and excerpt before saving. Follow-up suggestions are sent after the answer.

## Conventions

- TypeScript everywhere, strict, no `any`. Avoid `as unknown as` unless it's a SQLite row cast.
- Backend logs go through `logger.<level>('tag', message)`. Never log document text, questions or keys. Log statuses, counts and ids.
- Errors shown to users are plain sentences. Server errors never expose exception text (see `errors.ts`). Use `UserFacingError` (`ingest/extract.ts`) for ingestion failures the user can act on.
- New environment variables go in `config.ts`, `.env.example` and `docs/CONFIGURATION.md` together.
- Comments explain why, not what. Keep functions small and named for what they do.
- Frontend: Tailwind with the CSS variables in `globals.css`. Logic lives in hooks in `lib/`, and components stay presentational.

## Things that are easy to get wrong

- **Changing chunking:** bump `CHUNKER_VERSION` in `ingest/chunk.ts`. Ready documents are re-indexed at startup. Changing the embedding model or dimension also triggers a re-index automatically.
- **Gemini model names:** the SDK calls the v1 API. Aliases like `gemini-flash-lite-latest` exist only on v1beta and return 404. Check a model on v1 before adding it as a default or fallback.
- **Two retrieval modes:** small libraries use whole-scope reading, larger ones use ranked search. `api-search.test.ts` re-runs the API suites with `WHOLE_CONTEXT_MAX_CHARS=0`, so a retrieval change must pass in both modes. Run `npm run eval:retrieval` too.
- **Unit tests can't see provider behavior.** Tests use fake providers. For changes to prompts, retrieval, models or quota handling, also run the app against a real key and ask questions about `samples/` (for example the home office stipend, Datadog's Q1 budget and "And for Figma?", the payments escalation contact, and an off-topic question that must be refused).
- **Free Gemini quotas are small.** Quota errors (429) pause indexing or end in a clear chat error. Don't add provider calls to the answer path without counting them against the 12-request budget.
- **Windows is a supported dev platform.** Use `path.join`, not hard-coded separators, and keep `scripts/start.mjs` working there.

## Definition of done

1. `npm run typecheck`, `npm run lint` and `npm test` pass. The test count doesn't drop without a stated reason.
2. Behavior changes have a test, at the lowest level that can show the behavior (`unit.test.ts` for pure functions, `api/*.suite.ts` for routes).
3. Anything touching upload, retrieval, answers, replacement or deletion was also checked in the running app.
4. The docs say what the code does: `README.md`, `docs/*.md`, this file.
5. Your report says what you ran, what passed, and what you couldn't verify.

## Don't

- Don't commit `.env`, API keys, uploaded files, `data/` or real user documents.
- Don't add a dependency when a few lines of code will do, and never add one for a feature the product rules exclude.
- Don't weaken a product rule to make a test pass or an answer look better.
- Don't rewrite git history (`reset`, `filter-branch`, force-push) or commit unless asked. Use Conventional Commit prefixes (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`).
