# ViralLens Docs

Upload PDFs, text files and Markdown, then ask questions about their contents.
Answers cite the passages they use so you can check the evidence.

## Features

- Upload PDF, TXT and Markdown files up to 25 MiB and track indexing in the document library.
- Ask follow-up questions, request summaries or compare documents. Limit a question to selected files if needed.
- Open a citation to see its file, page, section and excerpt when available.
- See tool status and answer text as they stream. Suggested follow-up questions may arrive after the answer.
- Upload a new version under the same filename and keep the existing version searchable until its replacement is ready.
- Sign in to your own library and chat history. Delete documents or clear your chat history from the app.

## Requirements

- **Node.js 22.13 or later** and npm. The launcher checks this: `node:sqlite` works without a flag from 22.13.
- A **Gemini API key** for embeddings and, by default, answers. [Google AI Studio](https://aistudio.google.com/apikey)
- Network access for the first install and build, the initial reranker download, and AI provider requests.

## Quick start

From the repository root, run:

```bash
npm start
```

The launcher installs dependencies when needed, creates `.env` from `.env.example` with a random JWT secret, and prompts for a Gemini key if one is missing. For a non-interactive run, provide `GEMINI_API_KEY` in the root `.env` or process environment before starting. Keep `.env` private.

The launcher builds both workspaces as needed and waits for the backend health check before starting the frontend. Open **http://localhost:3000** and sign up. The API defaults to **http://localhost:4000**. Local files and the database are stored under `data/` by default. [Configuration](docs/CONFIGURATION.md)

## Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Set up, build and start both apps. |
| `npm run dev` | Run both apps with file watching. Run the initial setup first. |
| `npm run build` | Compile the backend and build the frontend. |
| `npm run typecheck` | Run TypeScript checks for both workspaces without emitting files. |
| `npm run lint` | Run frontend ESLint. |
| `npm test` | Run the backend suite with simulated AI providers. |
| `npm run samples` | Regenerate the files in `samples/`. |
| `npm --workspace=frontend run lint` | Lint the frontend. |
| `npm run eval` | Evaluate answers, citations and document lifecycle against a running backend. |
| `npm run eval:retrieval` | Measure retrieval against the recorded baseline. |

## Project structure

```text
.
├── .env.example   Environment defaults
├── package.json   Workspace scripts
├── backend/
│   ├── scripts/   Sample generator
│   ├── src/       API, ingestion and chat agent
│   └── test/      Unit and API tests
├── docs/
├── eval/
│   ├── questions.json
│   ├── retrieval-baseline.json
│   ├── retrieval.mts
│   └── run.mts
├── frontend/
│   └── src/       Next.js pages, components and client code
├── samples/       Files for the walkthrough
└── scripts/
    └── start.mjs  App launcher
```

## How to verify in 5 minutes

Once the app is running, sign up and upload [the policy PDF](samples/sample-policy.pdf), [the budget table](samples/sample-table.pdf) and [the on-call runbook](samples/sample-runbook.txt). Wait for all three to show **Ready**, then open Chat.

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

Built with AI coding agents (Claude Code and OpenAI Codex) and Google Stitch for UI concepts. The agent rules are in [CLAUDE.md](CLAUDE.md). The main prompts, and the places the AI was wrong and how each was caught, are in [AI Usage](docs/AI_USAGE.md). One example: an AI-chosen fallback model name that only existed on Gemini's beta API, which made answers fail once the main model's quota ran out. A live test caught it, not the unit tests.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) for the data model, indexing and agent flows.
- [API](docs/API.md) for routes, responses and examples.
- [Evaluation](docs/EVALUATION.md) for checks and recorded baseline results.
- [Configuration](docs/CONFIGURATION.md) for environment variables and defaults.
- [AI Usage](docs/AI_USAGE.md) for how AI tools were used during development.
