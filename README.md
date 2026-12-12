# ViralLens Docs

Ask questions about your own documents and get answers you can check. Every sentence cites the passage it came from; when the documents don't say, the app says so instead of guessing. A wrong answer is treated as worse than no answer.

---

## Run it

Requires **Node.js ≥ 22.13** and a Google Gemini API key (free: https://aistudio.google.com/apikey).

```bash
npm start
```

That one command installs dependencies, creates `.env` with a random JWT secret, asks for your Gemini key (or reads `GEMINI_API_KEY` from `.env`), builds both apps and starts them. Open **http://localhost:3000**, create an account, upload a file from `samples/`, and ask about it.

- Both servers listen on this machine only (`127.0.0.1`). No Docker, no external database: everything lives in `data/`.
- The first start downloads two small local models (roughly 100 MB) into `data/models`; answers work while they load (`/api/health` shows `starting`).
- Development with hot reload: `npm run dev` (needs the `.env` that `npm start` creates). To enable the local login shortcut, set `DEV_ADMIN_EMAIL` and `DEV_ADMIN_PASSWORD` (at least 8 characters) in `.env`, restart the backend, and open `/login`. The shortcut is available only outside production with a loopback backend host.
- Tests: `npm test` (unit, API and migration tests, offline, no API key). Retrieval eval: `npm run eval:retrieval` (needs the key).

---

## How it works

**Upload.** A file (PDF, TXT, Markdown, ≤ 25 MB) is stored under a random name and queued in SQLite. A background worker extracts text with its layout (headings, tables, two-column pages, running headers removed), splits it into searchable passages, embeds them with Gemini, and writes chunks, vectors (`sqlite-vec`) and keywords (`FTS5`) in one transaction. When a PDF omits table headers on later pages, the app carries them over if the columns align and the layout or text indicates a continuation. Each table passage cites the page containing its data rows.

**Ask.** Obvious greetings, thanks, and library questions take a fast path. For other messages, one model call uses the recent conversation to choose a conversational reply, revision, or document search before retrieval.
- Conversational replies use a fixed set of responses. Revisions reuse the previous answer and its citations. Search uses the planner’s standalone question when it resolves a follow-up, then applies the document lookup, summary, comparison, or count rules.
- Planning shares the answer’s provider request budget. If the planner fails to produce a valid result, the app falls back to its rules.
- A summary reads the indexed passages of the selected or named document in order and cites the PDF pages behind its key points. If the text exceeds the input budget for one request, the summary samples across the document and reports how many passages were read. It also flags pages with no searchable text.
- If the documents in scope are small (≤ 24k characters), the model reads all of them in order and decides itself whether they answer the question. Questions like "how many companies has he worked at?" need every section, and scores could not tell related short questions from unrelated ones.
- Otherwise hybrid search (vectors + FTS5 keywords, fused with RRF) feeds a local cross-encoder reranker; count/list questions also read the whole sections around the best hits and say when coverage may be partial. Weak matches can skip the document answer draft.
- A streamed LLM call drafts the answer from passages marked as untrusted evidence. The **grounding guard** checks the response. When evidence is weak or missing, the app can retry search once with up to two alternate phrasings and wider coverage. If the draft fails verification, the server can check a verbatim excerpt against its cited page.

**The grounding guard** (`backend/src/chat/answer.ts`) removes, sentence by sentence:
- sentences without a valid citation (only a short "not mentioned" note may stand alone);
- numbers that are not in the cited passage, unless derived exactly: a total equal to the sum of the listed figures, a count equal to the listed cited items (only for count questions), a difference of two stated figures, a duration equal to a date range in the cited passage ("Jan 2023 – Present" → 3 years 11 months);
- sentences that a local NLI model finds contradicted by their source.
If some statements are removed, the answer says so. When a question requires document evidence and no answer survives the checks, the app shows the closest passages when available.

**Versions.** Uploading a file with the same name stages the new version next to the old one; the old one stays searchable until the new one is indexed, then they swap in one transaction. If the new version fails, the old one stays in use. Answers that cited the old version keep their text but lose the excerpt and are marked "replaced by a newer version".

**Delete.** Deleting an active document removes its stored file, chunks, vectors and keywords, and discards any pending replacement. Saved answers citing any version and library overviews that listed the file are removed with their questions. The app records the file removal in the same transaction as the deletion so it can retry after an interruption. SQLite `secure_delete`, FTS5 secure-delete and a WAL checkpoint clear the deleted text from the local database. If an answer is being generated when one of its sources or context messages is removed, the app asks the user to retry. Local deletion cannot remove data held by an AI provider.

**Privacy.** Every query is scoped by user id (database, vector partition, keyword index, files). Server logs contain counts and ids, never document text, answers or filenames.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| SQLite + sqlite-vec + FTS5, no external services | One command, nothing to install, transactions across text, vectors and keywords, so delete and replace are atomic | One machine; vectors are scanned per user partition, fine to tens of thousands of chunks |
| Read small scopes whole, let the model judge relevance | Retrieval misses answers spread over sections; on a one-page résumé, related and unrelated short questions had overlapping similarity scores (e.g. "skills" 0.58, "his salary" 0.57) | A lookup in a small library may use a draft and an excerpt check before refusing |
| Conversation planning and rule-based search routing | Uses recent context for follow-ups, while keeping document answers grounded | One bounded planning call for messages outside the fast path |
| Verify the full answer before display | The guard checks all claims and citations together | The app shows a progress indicator until the check finishes |
| Exact derivation rules for computed numbers | "Probably right" sums and counts are how wrong answers get through | Some correct computed answers are trimmed (e.g. a rounded "about 4 years") |
| Local reranker and NLI verifier (ONNX, CPU) | No API cost or quota, no document text leaves the machine for them | A one-time model download (roughly 100 MB) and some CPU time per question |
| Gemini for embeddings and answers (Claude optional for answers) | Free tier is enough to try the app | Document text is sent to Google (see Privacy); free-tier daily limits |
| Local run, no deployment | A hosted backend would cost money for a take-home | Reviewers run it themselves |

---

## Design decision

Upload-time question generation was removed: it cost LLM calls on every upload and did not scale to large documents (only the first batches of a long document got questions). Search relies on keyword + vector search with a local reranker, the standard approach. Uploads make 0 LLM calls; Gemini is used only for chunk embeddings.

With question generation removed, the six-document retrieval eval (December 2026) gives 100% recall with default settings, and 98% recall (MRR 0.93) with search forced (`WHOLE_CONTEXT_MAX_CHARS=0`); the one miss is a paraphrase. A comparison against question generation switched on was not run.

**Quota use.** Most questions use one answer request and up to one query embedding request. Draft, query rewriting, and excerpt selection share a cap of 3 generation requests, including provider retries and fallback models. If embeddings are unavailable, keyword search can use the alternate phrasings. Requests are counted per model in the server log (`[usage] <model> answer: N today`).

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

1. **A wrong answer that passes the guard.** The guard checks citations and numbers, and the verifier catches contradictions, but a sentence can cite a real passage and still misread it (wrong person, wrong year, wrong condition). The citation is always shown so the reader can check.
2. **Untrusted documents.** Document text is passed as evidence, never as instructions, and answers render without remote images or unsafe links; a cleverly written document can still bias how the model words an answer.
3. **Retrieval misses in large libraries.** Above 24k characters, search decides what the model sees; a fact phrased very differently from the question can be missed and the answer will be "not found" (`npm run eval:retrieval` with `WHOLE_CONTEXT_MAX_CHARS=0`, December 2026: 98% recall on 54 answerable questions over the six sample documents; the one miss is a paraphrase).
4. **Third-party AI.** Gemini receives chunk text for embeddings at upload. The answer provider receives evidence passages when generating an answer. Quotas and outages surface as clear errors; uploads wait for quota instead of failing.
5. **Single-machine data.** `data/` holds everything; there is no backup.

---

## Project map

- `backend/src/ingest` — extraction, chunking, embedding, durable queue.
- `backend/src/chat` — intent routing, retrieval, reranker, grounding guard, verifier.
- `backend/src/routes` — auth, documents, chat (JSON and streaming).
- `frontend/src` — Next.js app: library, chat with citations and source inspector.
- `eval/` — question set and retrieval eval. `samples/` — test documents.
- [AI usage](AI_USAGE.md) and [architecture](ARCHITECTURE.md).
