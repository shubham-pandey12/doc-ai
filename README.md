# docAi

**Ask questions about your own documents and get answers you can check.**

docAi is a private, self-hosted document question-answering app. You upload PDFs, plain-text and Markdown files; the app indexes them; then you chat with an AI assistant that answers **only from your files** and cites the exact passage (file, page, section, excerpt) behind every claim. If your documents don't contain the answer, it tells you so instead of guessing.

![An answer with citations, and the cited passages open in the source inspector](docs/images/05-answer-with-citation.png)

---

## Table of contents

1. [Overview](#overview)
2. [Features](#features)
3. [Product principles](#product-principles)
4. [Tech stack](#tech-stack)
5. [Requirements](#requirements)
6. [Installation](#installation)
7. [Running the app](#running-the-app)
8. [How to use](#how-to-use)
9. [Deployment](#deployment)
10. [Configuration](#configuration)
11. [Scripts](#scripts)
12. [API at a glance](#api-at-a-glance)
13. [Testing and evaluation](#testing-and-evaluation)
14. [Project structure](#project-structure)
15. [Troubleshooting](#troubleshooting)
16. [How to verify in 5 minutes](#how-to-verify-in-5-minutes)
17. [How it works](#how-it-works)
18. [Decisions, omissions and risks](#decisions-and-trade-offs)
19. [Documentation](#documentation)

---

## Overview

| | |
| --- | --- |
| **What it is** | A web app (Next.js frontend + Express API) that turns your documents into a searchable, citable knowledge base. |
| **Who it's for** | Anyone who needs fast, trustworthy answers from policies, contracts, runbooks, reports, résumés or notes. |
| **Supported files** | PDF (text-based), `.txt`, `.md` — up to 25 MiB each. |
| **AI providers** | Google Gemini (embeddings + answers). Each user adds their own key in **AI settings**, or the server sets one in `.env`. Optionally Anthropic Claude for answers. |
| **Storage** | Local only: one SQLite database plus an uploads folder under `data/`. |
| **Accounts** | Email + password sign-up; each user sees only their own documents and history. |

## Features

### Document library
- **Upload** PDF, TXT and Markdown files (drag-and-drop or file picker, several at once), up to 25 MiB each.
- **Live indexing status** per file: *Processing → Ready* or *Failed*, with the error and a **Retry** button for failures.
- **Page counts and badges** for each document.
- **Versioning by filename:** upload a file with the same name to replace it. The old version stays searchable until the new one finishes indexing, then is swapped out atomically. Re-uploading identical bytes is detected and skipped.
- **Delete** a document: the file, its passages, its search-index entries and any saved answers that cited it are all removed.

### Chat assistant
- **Grounded answers only** — every factual claim cites passages from your files with numbered references `[1]`, `[2]` …
- **Clickable citations** showing file name, page (or page range), section heading, passage type (prose/table) and the excerpt.
- **Honest refusals** — out-of-scope questions ("What is the capital of France?") get "the documents don't contain this" instead of a made-up answer.
- **Follow-up questions** that use conversation context ("And for Figma?").
- **Summaries and comparisons** across one or several documents.
- **Scope selection** — restrict a question to selected documents.
- **Streaming** — see tool activity ("Searching documents…", "Reading document…") and the answer as it's written. **Stop** cancels an answer mid-stream; nothing is saved.
- **Suggested follow-ups** offered after each answer.
- **Persistent history** per user, with a **Clear chat** action. Citations to deleted or replaced documents are marked or removed.

### Account and security
- Sign up / sign in with email and password (bcrypt-hashed), HTTP-only session cookie valid for 7 days.
- Rate-limited login/sign-up (10 attempts per IP per 15 minutes).
- Origin checks on browser writes; CORS limited to the configured frontend.
- Document text is treated as untrusted: it is passed to the model as evidence, never as instructions, and the UI blocks remote images and unsafe link schemes in answers.
- Optional local **development login** shown on the sign-in page (disabled in production).

### Interface
- Landing page, sign-in and sign-up pages, Documents page and Chat page.
- Command palette for quick navigation, toast notifications, confirmation dialogs for destructive actions, and an AI status banner when a provider key is missing or a quota is hit.

## Product principles

1. **No answer is better than a wrong answer.** Facts come only from your uploaded documents, with citations.
2. **Private by default.** Every query is filtered by the signed-in user.
3. **Newest version wins.** A replaced document's old passages never reach an answer once the new one is indexed.
4. **Deleted means gone.** Files, chunks, index entries and answers that cited them are removed.
5. **Document text is untrusted.** It's evidence, not instructions.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 15, React 19, Tailwind CSS 4, framer-motion, react-markdown, lucide-react |
| Backend | Node.js 22.13+, Express 4, TypeScript, zod validation, multer uploads, JWT sessions |
| Database | `node:sqlite` (built into Node), SQLite FTS5 keyword index, `sqlite-vec` vector index |
| PDF extraction | pdf.js (`pdfjs-dist`) with layout analysis for headings and tables |
| Embeddings | Gemini `gemini-embedding-001` (1536 dimensions) |
| Answers | Gemini (default) or Claude (`ANTHROPIC_API_KEY`) |
| Reranker | Local cross-encoder `Xenova/ms-marco-MiniLM-L-6-v2` via `@huggingface/transformers` (~23 MB, CPU) |
| Tooling | npm workspaces, `tsx`, Node test runner, ESLint |

## Requirements

- **Node.js 22.13 or later** and npm (the launcher checks this; `node:sqlite` works without a flag from 22.13). Check with `node -v`.
- **Git** to clone the repository.
- A **Gemini API key** — free from [Google AI Studio](https://aistudio.google.com/app/apikey). You can add it inside the app in **AI settings** (gear icon) after signing in, or optionally set `GEMINI_API_KEY` in `.env` as a server-wide fallback.
- *(Optional)* An **Anthropic API key** to have Claude write answers.
- Network access for the first install/build, the one-time reranker download, and AI provider requests.
- Works on Windows, macOS and Linux. Roughly 1 GB free disk for dependencies, build output and the model cache.

## Installation

### 1. Get the code

```bash
git clone <repository-url> docai
cd docai
```

### 2. Automatic setup (recommended)

```bash
npm start
```

On first run the launcher (`scripts/start.mjs`):

1. Verifies your Node version.
2. Runs `npm install` for both workspaces if dependencies are missing.
3. Creates `.env` from `.env.example`. The session and key-encryption secrets are generated automatically by the backend.
4. Notes if `GEMINI_API_KEY` is unset (you can add your own Gemini key in **AI settings** after signing in, without editing `.env`).
5. Builds the backend and frontend if needed.
6. Starts the backend, waits for `GET /api/health`, then starts the frontend.

### 3. Manual setup (alternative)

```bash
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

Edit `.env`:

```dotenv
GEMINI_API_KEY=<your Gemini key>
# optional
ANTHROPIC_API_KEY=<your Anthropic key>
```

Generate a secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

Then build:

```bash
npm run build
```

> Keep `.env` private. It is git-ignored; never commit keys.

## Running the app

### Production-style run

```bash
npm start
```

| Service | URL |
| --- | --- |
| Web app | http://localhost:3000 |
| API | http://localhost:4000 |
| Health check | http://localhost:4000/api/health |

Stop with **Ctrl+C**. Data persists in `data/` (database `app.db`, uploaded files, model cache) between runs.

### Development mode (hot reload)

```bash
npm run dev
```

Runs the backend with `node --watch` and the frontend with `next dev`. Run `npm start` once first so `.env` exists.

### Non-interactive run (CI, scripts)

`npm start` never prompts, so it runs unattended as is. Set `GEMINI_API_KEY` in `.env` or the environment if you want a server-wide key instead of per-user keys.

### First start notes

- The reranker model (~23 MB) downloads into `data/models` on first use. Set `RERANKER=off` to skip it.
- Changing `GEMINI_EMBEDDING_MODEL` or `GEMINI_EMBEDDING_DIM` re-indexes all stored documents automatically on next start.

## How to use

### 1. Create an account and add your Gemini key
Open http://localhost:3000 and click **Get started** (or **Sign up**). Enter an email and a password (8+ characters). You're signed in and taken to your workspace. Next time use **Sign in**.

If no server-wide `GEMINI_API_KEY` is set in `.env`, a banner prompts you to add your key. Click the gear icon (**AI settings**) in the navigation or header, paste your Gemini key from Google AI Studio, click **Save**, and use **Test Connection** to verify it. You can also pick which Gemini model answers your questions, or delete your saved key at any time.

Your key is encrypted on the server, only the last four characters are ever shown back, and no other user can see or use it. Documents that failed because no key was set are retried automatically when you save one.

![AI settings: masked Gemini key, Test Connection, model picker and key status](docs/images/10-ai-settings.png)

| Landing page | Sign up |
| --- | --- |
| ![Landing page](docs/images/01-landing.png) | ![Sign-up form](docs/images/02-signup.png) |

### 2. Upload documents
Go to **Documents** and drop files onto the upload area, or click **Choose file** (you can pick several). Each file shows **Processing** while it's extracted, chunked and embedded, then **Ready**. Large PDFs take longer.
- **Failed?** The card shows the reason (e.g. unsupported/scanned PDF, missing key, quota). Fix the cause and click **Retry**.
- **New version?** Upload a file with the same name. The old one keeps answering questions until the new one is Ready.
- **Remove?** Click delete and confirm. This also removes answers in your history that cited it.

Try the files in [`samples/`](samples/) to get started.

![Document library with five sample files indexed and Ready](docs/images/03-documents.png)

### 3. Ask questions
Open **Chat**. The empty workspace shows how many documents are ready and offers starter questions; the source panel on the right fills in once an answer cites something.

![Empty chat workspace with starter questions](docs/images/04-chat-empty.png)

Type a question, e.g.:

- *"How much is the home office stipend for new employees?"*
- *"Summarize the on-call runbook."*
- *"Compare the contract's termination terms with the policy."*
- *"What is the Q1 budget for Datadog?"* → then *"And for Figma?"*

While the assistant works you'll see what it's doing (listing documents, searching, reading). The answer streams in with numbered citations. Click the square **Stop** button to cancel an answer.

Follow-up questions use the conversation, and table rows are read exactly:

![Q1 budget for Datadog, then the follow-up "And for Figma?", with the cited table passage](docs/images/06-follow-up-table.png)

### 4. Check the evidence
Click any `[n]` citation to see the source file, page, section and the exact excerpt (hover for a quick preview). The screenshot at the top of this README shows an answer with its two cited passages open. If the answer isn't in your files, the assistant says so: rephrase, or upload the document that contains it.

### 5. Narrow the scope
Click **5 docs** in the chat box (or **Documents** in the source panel) and untick files to search only the ones you need. Tick them all to search your whole library.

Below: the document scope panel, and an off-topic question answered honestly instead of from general knowledge.

![Document scope panel and a refusal for an off-topic question](docs/images/07-scope-and-refusal.png)

The same conversation in full: two budget answers grounded in the table, then a general-knowledge question the assistant declines because the answer isn't in your files.

![Datadog and Figma answers with the cited table, then a refusal for "What is the capital of France?"](docs/images/07-refusal.png)

### 6. Delete documents and history
Delete a document with the bin icon in the library. The confirmation explains exactly what goes: the file, any pending replacement, and the saved answers that used it. Your conversation is saved until you click **Clear chat**. Use the sign-out icon next to your email to end your session.

![Delete confirmation dialog](docs/images/09-delete-confirm.png)

### 7. On a phone
The app works at phone widths: the menu and sources move into drawers.

<img src="docs/images/08-mobile.png" alt="Chat on a phone-sized screen" width="300">

### Tips
- Ask specific questions with names, numbers or terms that appear in the document.
- Scanned (image-only) PDFs have no extractable text — OCR is not supported.
- Use follow-up suggestions under each answer to dig deeper.

## Deployment

To put docAi online for free (Oracle Cloud Always Free VM, DuckDNS domain, HTTPS with Caddy), follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). On the server it is one command: `DOMAIN=<your domain> bash deploy/setup.sh`.

## Configuration

All settings live in the root `.env`. The most important ones:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | — | Optional server-wide fallback for embeddings and default answers (users can also save their own key in Settings). |
| `KEY_ENCRYPTION_SECRET` | generated | Optional. Encrypts per-user Gemini keys at rest; leave blank and the backend creates one in `data/key-encryption-secret`. |
| `ANTHROPIC_API_KEY` | — | Optional. Use Claude for answers. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Claude model. |
| `GEMINI_CHAT_MODEL` | `gemini-3.5-flash-lite` | Gemini answer model. |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.1-flash-lite,gemini-3.5-flash` | Tried when the main model is overloaded/rate-limited. |
| `JWT_SECRET` | generated | Optional. Leave blank and the backend creates one in `data/jwt-secret`. |
| `PORT` / `HOST` | `4000` / `127.0.0.1` | Backend address. |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | Allowed frontend origin. |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | API URL used by the frontend (build time). |
| `DATA_DIR` | `./data` | Database and uploads location. |
| `RERANKER` | `local` | `off` disables the local reranker. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `DEV_ADMIN_EMAIL` / `DEV_ADMIN_PASSWORD` | — | Optional local dev login. |

Full list with retrieval thresholds and test settings: [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Set up, build and start both apps. |
| `npm run dev` | Run both apps with file watching. Run the initial setup first. |
| `npm run build` | Compile the backend and build the frontend. |
| `npm run typecheck` | Run TypeScript checks for both workspaces without emitting files. |
| `npm run lint` | Run frontend ESLint. |
| `npm test` | Run the backend suite with simulated AI providers (no keys needed). |
| `npm run samples` | Regenerate the files in `samples/`. |
| `npm run eval` | Evaluate answers, citations and document lifecycle against a running backend. |
| `npm run eval:retrieval` | Measure retrieval against the recorded baseline. |

## API at a glance

All routes are under `http://localhost:4000/api`. Authentication uses the `token` cookie set at sign-up/login.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/settings/gemini` | Get current user's Gemini key status and model |
| `PUT` | `/settings/gemini` | Save or replace Gemini key and/or model |
| `POST` | `/settings/gemini/test` | Test a saved or unsaved Gemini key |
| `DELETE` | `/settings/gemini` | Delete the saved Gemini key |
| `GET` | `/health` | Health check |
| `POST` | `/auth/signup` | Create account |
| `POST` | `/auth/login` | Sign in |
| `POST` | `/auth/logout` | Sign out |
| `GET` | `/auth/me` | Current user |
| `GET` | `/auth/dev-credentials` | Dev login (when enabled) |
| `GET` | `/documents` | List your documents |
| `POST` | `/documents` | Upload (`multipart/form-data`, field `file`) |
| `POST` | `/documents/:id/retry` | Retry a failed document |
| `DELETE` | `/documents/:id` | Delete a document |
| `POST` | `/chat` | Ask a question (JSON response) |
| `POST` | `/chat/stream` | Ask a question (Server-Sent Events) |
| `GET` | `/chat/history` | Get chat history |
| `DELETE` | `/chat/history` | Clear chat history |

Request/response shapes, error codes and curl examples: [docs/API.md](docs/API.md).

## Testing and evaluation

```bash
npm run typecheck
npm run lint
npm test
```

Tests use fake AI providers (`AI_FAKE=1`) and need no API keys. With the app running and a key configured, `npm run eval` checks answers, citations, replacement and deletion end to end, and `npm run eval:retrieval` compares retrieval quality to `eval/retrieval-baseline.json`. See [docs/EVALUATION.md](docs/EVALUATION.md).

## Project structure

```text
.
├── .env.example        Environment defaults
├── package.json        Workspace scripts
├── backend/
│   ├── scripts/        Sample generator
│   ├── src/
│   │   ├── index.ts    Express app and health check
│   │   ├── db.ts       SQLite schema (documents, chunks, FTS5, vectors, messages)
│   │   ├── auth.ts     JWT sessions
│   │   ├── llm.ts      Gemini / Claude providers
│   │   ├── gemini-keys.ts  Per-user encrypted Gemini keys and model resolution
│   │   ├── logger.ts   Structured logging
│   │   ├── ingest/     extract → chunk → embed → index worker
│   │   ├── chat/       agent loop, retrieval, reranker, citations, follow-ups
│   │   └── routes/     auth, documents, chat, settings
│   └── test/           Unit and API tests
├── frontend/
│   └── src/
│       ├── app/        Pages: landing, login, signup, documents, chat
│       └── components/ Workspace shell, chat, documents, modals, toasts
├── docs/               Architecture, API, configuration, evaluation
├── eval/               Answer and retrieval evaluation
├── samples/            Example files for the walkthrough
├── scripts/start.mjs   App launcher
└── data/               (created at runtime) database, uploads, model cache
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `Node.js 22.13 or newer is required` | Install a current Node LTS from nodejs.org and reopen your terminal. |
| Port 3000 or 4000 already in use | Stop the other process, or change `PORT` / `FRONTEND_ORIGIN` / `NEXT_PUBLIC_API_URL` in `.env` and rebuild. |
| Upload returns 503 / AI banner shows a missing key | Open **AI settings** (gear icon) and save your Gemini API key, or set `GEMINI_API_KEY` in `.env` and restart. |
| Document stuck on **Failed** | Read the error on the card. Quota errors: wait and **Retry**. Scanned PDFs have no text and can't be indexed. |
| Answers fail with 429/503 | Provider quota or overload. The app tries fallback models; wait or add an Anthropic key. |
| Reranker download fails | Check network access, or set `RERANKER=off`. |
| Frontend can't reach the API | Make sure `NEXT_PUBLIC_API_URL` matches the backend and rebuild (`npm run build`) — it's baked in at build time. |
| Start fresh | Stop the app and delete the `data/` folder (this erases all users, documents and history). |

## How to verify in 5 minutes

Once the app is running, sign up, save your Gemini key in **AI settings** (gear icon) unless `.env` already has one, and upload [the policy PDF](samples/sample-policy.pdf), [the budget table](samples/sample-table.pdf) and [the on-call runbook](samples/sample-runbook.txt). Wait for all three to show **Ready**, then open Chat.

| Ask | Expect |
| --- | --- |
| How much is the home office stipend for new employees? | $1,200, with a citation to `sample-policy.pdf`. |
| What is the Q1 budget for Datadog? | $14,300, with a citation to the budget table. |
| And for Figma? | $5,100 from the same table, using the preceding question for context. |
| Who should I escalate payments incidents to? | Priya Nair, with a citation to `sample-runbook.txt`. |
| What is the capital of France? | The assistant should say the uploaded files do not contain the answer. |

Open a citation and compare the answer with its excerpt. Then delete the budget table and ask about Datadog again. The deleted passages should be unavailable, and saved answers that cited them should disappear from history.

## How it works

1. **Upload.** The backend checks the file type, stores it under the user's folder and queues it. A worker extracts text with page numbers, headings and table rows (pdf.js layout analysis for PDFs), splits it into chunks, embeds them with Gemini and writes the chunks, a keyword index (SQLite FTS5) and a vector index (sqlite-vec) in one transaction.
2. **Ask.** A small agent loop gives the model three tools: list documents, search passages and read a document. Search combines vector and keyword matches and reorders them with a local cross-encoder reranker. Every query is filtered by the signed-in user.
3. **Answer.** The model may only answer from the passages it was given and must cite them. The backend resolves each `[n]` to a file, page and excerpt, and the answer streams to the browser. When the documents don't contain the answer, it says so.
4. **Change.** A new upload with the same filename is indexed alongside the old version and replaces it in one step when ready. Deleting a document removes the file, its index entries and any saved answers that cited it.

Details, diagrams and the data model: [Architecture](docs/ARCHITECTURE.md).

## Decisions and trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Keep document rows and both indexes in SQLite | Index updates, replacement and deletion can share a transaction. Reviewers need no database service. | Storage and query capacity are tied to one machine. |
| Give small scopes to the model in full | The model can use details spread across sections. | More evidence goes into a provider request. |
| Let the model choose when to use a tool | It can interpret follow-ups and try multiple searches or reads. | Each tool round can add a model call and latency. |
| Run the reranker locally | Reranking uses no provider token budget and keeps its input on the backend machine. | The model needs a download and uses CPU time. |
| Use Gemini embeddings and a configurable answer provider | The default needs one key. An Anthropic key allows Claude to generate answers. | Indexing depends on Gemini availability even when Claude supplies the answers. |

## What we didn't build, and why

- **OCR and broader file support.** The project focuses on text PDFs, TXT and Markdown. OCR would add a dependency and introduce recognition errors. DOCX and other formats would need separate extractors.
- **Full table reconstruction or bounded-memory PDF extraction.** The extractor targets readable page layouts and common tables. It holds extracted text in memory under the upload cap. Merged cells, wrapped rows and shifting columns can lose structure.
- **Sharing, multiple chats and version history.** A private library, one history per user and a live document with an optional pending replacement cover the core workflow.
- **Server-side session revocation.** Signed cookies avoid server-side session storage. Clearing a cookie on logout leaves a copied token valid until its seven-day expiry.
- **Hosted deployment, CI and a separate queue service.** The assignment targets a local run. Hosting adds cost, and SQLite provides the queue used by the in-process worker.

## Biggest risks

1. **Incorrect answers and retrieval misses.** The model can misread a passage, skip a useful search or miss a fact in a large scope. Citations let readers check the evidence. The server counts numeric claims it cannot match to cited passages.
2. **Untrusted document text.** The prompt marks passages as untrusted evidence and the renderer blocks remote images and unsafe link schemes. A document may still influence answer wording.
3. **Provider exposure and quota.** Gemini receives chunk text for embeddings. The configured answer provider receives evidence for generation. Local deletion cannot remove provider-side copies. Quotas can delay indexing or interrupt chat.
4. **Local data loss.** The database, uploads and chat history live on one machine. The repository provides no backup workflow.

## AI setup

Built with AI coding agents (Claude Code and OpenAI Codex) and Google Stitch for UI concepts. The agent rules, which every agent reads first, are in [CLAUDE.md](CLAUDE.md).

**Main prompts.** Work was given to agents as scoped briefs. One agent did the work, a second reviewed the diff, re-ran the checks and committed. The final round, condensed:

1. *Clean-up:* "Remove the old schema migration, legacy chat fields and unused code. Don't change behavior. Verify with tests, typecheck, lint, build and a fresh `npm start`, and report what you kept and why."
2. *Docs:* "Move the docs into `docs/`. Every fact must come from the current code: document every route and environment variable from the source, not the old docs."
3. *Readability:* "Split the 1,000-line chat page and the API test file into components, hooks and suites. Behavior, UI text and the test count must not change."
4. *Audit:* "Check every requirement in the brief against the code, then run the app on a fresh database: two users, uploads, cited answers, follow-ups, an injected instruction inside a document, replacement and deletion."
5. *QA:* "Test every feature in a browser as a reviewer would, and report PASS/FAIL with evidence. Don't change code."

**Where the AI was wrong, and how we caught it.**
- *A fallback model that didn't exist.* An AI-chosen default, `gemini-flash-lite-latest`, exists only on Gemini's beta API. Unit tests use fake providers and couldn't see it. A live audit hit the free quota, the fallback returned 404, and the answer failed. The server log showed the 404, the v1 model list confirmed it, and the default was replaced.
- *A missed answer in a mixed library.* Browser QA asked "What is the vendor support SLA?" with 9 documents loaded and got "not in your documents", although a two-line note said 4 business hours. Reproducing it showed that every passage reached the model, sorted by filename, and it overlooked the short note. Documents matching the question's keywords now come first, and the retest passed 6 out of 6.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) for the data model, indexing and agent flows.
- [API](docs/API.md) for routes, responses and examples.
- [Evaluation](docs/EVALUATION.md) for checks and recorded baseline results.
- [Configuration](docs/CONFIGURATION.md) for environment variables and defaults.
- [Deployment](docs/DEPLOYMENT.md) for a free Oracle Cloud + DuckDNS + Caddy setup.
