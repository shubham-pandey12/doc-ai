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

## Documentation

- [Architecture](docs/ARCHITECTURE.md) for the data model, indexing and agent flows.
- [API](docs/API.md) for routes, responses and examples.
- [Decisions](docs/DECISIONS.md) for trade-offs, omissions and risks.
- [Evaluation](docs/EVALUATION.md) for checks and recorded baseline results.
- [Configuration](docs/CONFIGURATION.md) for environment variables and defaults.
- [AI Usage](docs/AI_USAGE.md) for how AI tools were used during development.
