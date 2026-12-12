# ViralLens Docs

Ask questions about your documents and check the cited passages. The assistant can also summarize files, compare documents and answer general questions.

---

## Run it

Requires **Node.js ≥ 22.13** and a Google Gemini API key (free: https://aistudio.google.com/apikey).

```bash
npm start
```

That one command installs dependencies, creates `.env` with a random JWT secret, asks for your Gemini key (or reads `GEMINI_API_KEY` from `.env`), builds both apps and starts them. Open **http://localhost:3000**, create an account, upload a file from `samples/`, and ask about it.

- Both servers listen on this machine only (`127.0.0.1`). No Docker, no external database: everything lives in `data/`.
- The first start downloads the local reranker (about 23 MB) into `data/models`; search can use the fused keyword and vector results while it loads (`/api/health` shows `starting`).
- Development with hot reload: `npm run dev` (needs the `.env` that `npm start` creates). To enable the local login shortcut, set `DEV_ADMIN_EMAIL` and `DEV_ADMIN_PASSWORD` (at least 8 characters) in `.env`, restart the backend, and open `/login`. The shortcut is available only outside production with a loopback backend host.
- Tests: `npm test` (unit, API and migration tests, offline, no API key). Retrieval eval: `npm run eval:retrieval` (needs the key).

---

## How it works

**Upload.** A file (PDF, TXT, Markdown, ≤ 25 MB) is stored under a random name and queued in SQLite. A background worker extracts text with its layout (headings, tables, two-column pages, running headers removed), splits it into searchable passages, embeds them with Gemini, and writes chunks, vectors (`sqlite-vec`) and keywords (`FTS5`) in one transaction. When a PDF omits table headers on later pages, the app carries them over if the columns align and the layout or text indicates a continuation. Each table passage cites the page containing its data rows.

**Ask.** The chat model (`backend/src/chat/agent.ts`) reads the recent conversation, document list and message before choosing how to respond.

- ordinary conversation, general questions, or "make it shorter" → it answers directly;
- a question about the documents → it calls `search_documents` (hybrid vector + keyword search with a local reranker), possibly several times with different wording;
- a summary or overview → it calls `read_document`, which reads the document in order (sampled across long documents, with a coverage note);
- "what have I uploaded?" → `list_documents`.

It then writes a natural answer in the requested shape (short, detailed, table, bullets), citing passages as `[n]`; the sources panel shows the file, section, page and excerpt. When the documents don't cover something it says so and suggests related topics. The UI shows what the assistant is doing ("Searching documents…") and streams the answer.

**Versions.** Uploading a file with the same name stages the new version next to the old one; the old one stays searchable until the new one is indexed, then they swap in one transaction. If the new version fails, the old one stays in use. Answers that cited the old version keep their text but lose the excerpt and are marked "replaced by a newer version".

**Delete.** Deleting an active document removes its stored file, chunks, vectors and keywords, and discards any pending replacement. Saved answers citing any version and library overviews that listed the file are removed with their questions. The app records the file removal in the same transaction as the deletion so it can retry after an interruption. SQLite `secure_delete`, FTS5 secure-delete and a WAL checkpoint clear the deleted text from the local database. If an answer is being generated when one of its sources or context messages is removed, the app asks the user to retry. Local deletion cannot remove data held by an AI provider.

**Privacy.** Every query is scoped by user id (database, vector partition, keyword index, files). Server logs contain counts and ids, never document text, answers or filenames.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| SQLite + sqlite-vec + FTS5, no external services | One command, nothing to install, transactions across text, vectors and keywords, so delete and replace are atomic | One machine; vectors are scanned per user partition, fine to tens of thousands of chunks |
| Read small scopes whole | The model sees details spread across multiple sections | More document text goes into the model request |
| Let the model choose document tools | Follow-ups use the conversation and difficult questions can use several searches | Each tool round adds a model step |
| Local reranker (ONNX, CPU) | No API cost or quota, no document text leaves the machine for it | A one-time model download and some CPU time per search |
| Gemini for embeddings and answers (Claude optional for answers) | Free tier is enough to try the app | Document text is sent to Google (see Privacy); free-tier daily limits |
| Local run, no deployment | A hosted backend would cost money for a take-home | Reviewers run it themselves |

---

## Retrieval and quota use

Uploads use Gemini for chunk embeddings. Search combines vector and keyword results with a local reranker. Keyword search still runs when the embedding provider is unavailable. The agent has up to five model steps and a shared budget of 12 provider requests per turn, including retries and fallback models. Gemini also caps attempts at three per step. The server logs request counts by model.

---

## What we didn't build, and why

- **OCR for scanned PDFs.** Detected and refused with a clear message. OCR adds a large dependency and its errors would undermine "wrong answer is worse than none".
- **Full table reconstruction.** Merged cells, cells wrapped across multiple lines, and tables whose columns shift between pages without a repeated header can lose structure. Simple two-column prose layouts are supported.
- **Bounded-memory extraction for very large PDFs.** Files are capped at 25 MB; a whole PDF's text is held in memory while it is indexed.
- **Multiple conversations, version history.** One chat history per user; only the latest version of a file is kept.
- **Server-side session revocation.** Sessions are signed cookies valid for 7 days; logging out clears the cookie but does not revoke a copied token.
- **Deployment and CI.** Not needed for a local take-home, and hosting costs money.

---

## Biggest risks

1. **A wrong detail in a natural answer.** The model can misread a person, year or condition in a cited passage. Readers can open the citation, and the server logs counts of numeric claims missing from the cited passages.
2. **Untrusted documents.** Document text is passed as evidence, never as instructions, and answers render without remote images or unsafe links; a cleverly written document can still bias how the model words an answer.
3. **Retrieval misses in large scopes.** Ranked search can miss an answer when the wording differs from the document. The model may try another query or read the document.
4. **Third-party AI.** Gemini receives chunk text for embeddings at upload. The answer provider receives evidence passages when generating an answer. Quotas and outages surface as clear errors; uploads wait for quota instead of failing.
5. **Single-machine data.** `data/` holds everything; there is no backup.

---

## Project map

- `backend/src/ingest` — extraction, chunking, embedding, durable queue.
- `backend/src/chat` — the agent (`agent.ts`), retrieval and reranker.
- `backend/src/routes` — auth, documents, chat (JSON and streaming).
- `frontend/src` — Next.js app: library, chat with citations and source inspector.
- `eval/` — question set, retrieval eval and end-to-end chat eval. `samples/` — test documents.
- [AI usage](AI_USAGE.md) and [architecture](ARCHITECTURE.md).
