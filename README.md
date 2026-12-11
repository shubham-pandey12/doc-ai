# ViralLens Docs

Private, grounded AI document intelligence platform. Sign up, upload your own PDF, TXT, and Markdown documents, and ask natural-language questions with verifiable inline source citations. When your documents do not contain enough evidence, ViralLens Docs explicitly refuses rather than guessing.

---

## Quick Start

Requires **Node.js ≥ 22.13** and a Google Gemini API key (free: https://aistudio.google.com/apikey).

```bash
npm start
```

That one command installs dependencies, creates `.env` with a random JWT secret, asks for your Gemini key (or reads `GEMINI_API_KEY` from `.env`), builds both apps and starts them. Open **http://localhost:3000**. Both servers listen on this machine only (`127.0.0.1`). The first start also downloads two small local models (~110 MB) into `data/models`; answers work while they load.

For development with hot reload: `npm run dev` (needs `.env`; `npm start` creates it).

No Docker or external database is required: data lives in `data/` (SQLite with `sqlite-vec` and `FTS5`, plus per-user uploaded files). An optional development login (`DEV_ADMIN_EMAIL` / `DEV_ADMIN_PASSWORD` in `.env`) is off unless both are set, and never active in production or on a non-local `HOST`.

### Privacy

- Files and the database stay on your machine (`data/`). Every query is scoped to the signed-in user.
- **Document text is sent to Google Gemini**: all of it once, to create embeddings (and, unless `ENRICHMENT=off`, a summary and the questions each passage answers); for each question, the passages used to answer it. With `ANTHROPIC_API_KEY` set, answers are written by Claude instead.
- Server logs contain counts and ids, never document text, answers or filenames.
- Signup does not say whether an email is registered, but a refused signup (409) still implies it: an accepted limit of open signup.

### Production Build & Evaluation

```bash
npm run build               # Compiles backend TypeScript and Next.js production bundle
npm test                    # 47 unit + end-to-end tests, offline (no API keys or quota)
npm run eval:retrieval      # Retrieval/routing metrics per question type over 6 document types (embeddings only)
npm run eval                # Live RAG evaluation against the real AI providers (requires app running)
```

---

## Implemented Functionality

### Frontend (Next.js App Router + TypeScript + Tailwind CSS v4)
Designed with **Google Stitch MCP** (`projects/10326272347858608033`, Concept B — *Premium AI Workspace*; see [DESIGN.md](DESIGN.md)):

- **Landing Page (`/`):** Honest product overview, 3-pane workspace preview, architecture-accurate privacy & grounding principles, and direct Sign in / Get started / Open Workspace navigation.
- **Authentication (`/login`, `/signup`):** Split desktop layout with value highlights, password visibility toggle, mode-appropriate placeholders, inline error alerts, friendly network-offline messaging, and collapsible Dev Login helper.
- **3-Pane Chat Workspace (`/chat`):**
  - *Left Sidebar (collapsible / mobile drawer):* Workspace navigation, Upload shortcut, `Active Context` ready-document scope checkboxes, user profile & sign out.
  - *Center Grounded Q&A Canvas:* Full Markdown + GFM table rendering (`react-markdown` + `remark-gfm`), clickable inline `[n]` citation pills, copy answer button, suggested starter prompts, visually distinct `Insufficient Evidence` refusal cards with expandable closest passages, retryable error alerts, and accessible Clear Chat modal.
  - *Right Contextual Inspector (collapsible / mobile drawer):* Segmented `Citations` / `Documents` tabs showing exact filename, section heading breadcrumb, page range, verbatim passage quote with copy button, and deleted-source notices.
- **Document Library (`/documents`):** Drag-and-drop upload zone (`PDF`, `TXT`, `MD` up to 25 MB), search bar, status filter tabs (`All`, `Ready`, `Processing`, `Failed`), file-type badges, `"Ask in Chat"` scoped link (`/chat?doc=<id>`), Retry failed ingestion, Replace & Delete confirmation modals (replacing `window.confirm`), and toast notifications surfacing `replaced` and `unchanged` upload outcomes.
- **Responsive Design:** Verified across Desktop (`1440px`), Mobile (`390px`), and Small Mobile (`360px`) with slide-over drawers and zero horizontal overflow.

### Backend (Express + TypeScript + SQLite)
- **Durable Ingestion Queue:** SQLite-backed worker with exponential backoff retries, layout-aware PDF extraction (preserving headings and repeating table headers across row-group chunks), and Gemini embeddings.
- **Understands the question, not just its words:** rule-based intent routing (greetings and "what documents do I have?" need no LLM; summaries read the document's opening; comparisons search each item), hybrid retrieval (per-user `sqlite-vec` KNN + `FTS5` BM25 + KNN over questions indexed at upload, fused via RRF), a **local reranker** for ordering, and **one streamed LLM call** that decides whether the passages answer the question. Off-topic questions are refused without any LLM call.
- **Upload-time enrichment:** a cheap LLM (its own quota) writes each document's profile and the questions each chunk answers, in everyday words, so "college" finds "Institute of Technology" in any kind of document.
- **Grounding:** untrusted `<evidence>` prompting, a guard that verifies citations and numbers, and a local NLI **claim verifier** that removes sentences their source contradicts.
- **Privacy, Replacement & Deletion:** Strict `user_id` scoping across DB, vector index, keyword index, and filesystem; atomic same-filename replacement; permanent deletion with saved chat citation scrubbing.

---

## Known Limitations & Planned Improvements

These constraints reflect the current backend architecture and are intentionally not faked in the UI:

- **Single Conversation Thread:** Backend stores one chronological chat history per user (`GET/DELETE /api/chat/history`). Multi-conversation threads are a planned improvement.
- **Draft-then-verified streaming:** answers stream as a draft; the grounding guard runs on the complete text and the verified final answer replaces the draft (sentence-level streaming verification is a possible improvement).
- **Binary Processing Status:** Ingestion reports `processing`, `ready`, or `failed` without percentage progress.
- **Atomic Replace (No Version Rollback):** Re-uploading the same filename replaces the previous version immediately without keeping historical snapshots.
- **No OCR / DOCX Support:** Scanned image-only PDFs are detected and rejected with a clear message; only PDF, TXT, and Markdown are supported.
- **Free-tier quotas:** about 20 answers per model per day and 1,000 embeddings per day. The backend fails fast with a clear "usage limit" message, uploads wait for the quota instead of failing, and the UI keeps the question with a one-click `Retry`.

---

## Documentation Index

- [ARCHITECTURE.md](ARCHITECTURE.md) — Backend RAG architecture, data model, API contracts, and scale path.
- [UI_AUDIT.md](UI_AUDIT.md) — Pre-redesign UI/UX audit and backend capability inventory.
- [DESIGN.md](DESIGN.md) — Approved Google Stitch Concept B design system and tokens.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) — Phased implementation checklist.
- [AI_USAGE.md](AI_USAGE.md) — AI tools, Stitch project references, genuine AI mistakes caught, and verification results.
