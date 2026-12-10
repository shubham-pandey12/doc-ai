# ViralLens Docs

Sign up, upload your own PDFs and text files, and chat with them. Every answer cites the passages it came from, and if your documents don't contain the answer the app says so instead of guessing.

## Run it

Requires Node.js ≥ 22.13 and a Google Gemini API key (the free tier works).

```bash
cp .env.example .env        # then set GEMINI_API_KEY and a random JWT_SECRET (32+ chars)
npm install
npm run dev                 # frontend http://localhost:3000, backend http://localhost:4000
```

No Docker or external database: data lives in `data/` (SQLite with the sqlite-vec and FTS5 indexes, plus the uploaded files). In development a login is shown on the sign-in page (set in `.env`, disabled in production).

Sample documents are in `samples/`. To run the evaluation (with the app running):

```bash
npm run eval
```

## How it works

- **Ingestion** runs on a durable queue stored in SQLite: it resumes after a restart and retries rate limits with backoff. PDFs are read layout-aware: table rows stay together, headings are detected, and running headers and footers are dropped. Chunks follow the document's section tree; tables are split by rows with the header repeated. Each chunk is embedded with its file and section path.
- **Retrieval** is hybrid. Vector search (sqlite-vec, partitioned per user) and BM25 keyword search (FTS5) results are fused with reciprocal-rank fusion. Duplicates are removed and the top candidates are reranked by the LLM. A confidence gate refuses before generating anything.
- **Answers** come only from an `<evidence>` block treated as untrusted text. A server-side grounding guard then removes any sentence that is uncited or states a number that is not in the passage it cites.
- **Privacy, versions, deletion.** Everything is scoped by user. Re-uploading a filename replaces the old version atomically. Deleting removes the file, the chunks and both index entries.

Details, data model, trade-offs, scale path and risks: [ARCHITECTURE.md](ARCHITECTURE.md).

## Configuration

See `.env.example`. Notable settings:

- `GEMINI_API_KEY` (required)
- `ANTHROPIC_API_KEY` (optional: use Claude for answers)
- `RERANK` (`auto` | `always` | `off`)
- `MIN_SCORE` (fallback gate)
- `DATA_DIR`

## Build

```bash
npm run build
```
