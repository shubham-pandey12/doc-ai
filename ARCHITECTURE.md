# ViralLens Docs — Architecture

Users sign up, upload their own documents and chat with them. Answers come **only** from that user's documents, every factual sentence carries a citation, and when the documents don't contain the answer the app says "I couldn't find this in your documents."

```
upload ─► validate ─► store file ─► documents row (queued)
                                         │
                       durable worker ◄──┘  (resumes after restart, retries with backoff)
                          │
      extract (pdfjs, layout-aware) ─► structure-aware chunking ─► embed (Gemini)
                          │
          one transaction: chunks + FTS5 keyword index + sqlite-vec vector index ─► ready

question ─► embed (1 request; + context query for follow-ups) ─► vector KNN + BM25 per query ─► RRF fusion
        ─► dedupe / per-doc cap ─► local cross-encoder rerank (ms, no API) ─► relevance gate
        ─► ONE streamed LLM call ─► grounding guard ─► final answer + sources
```

## Requirements → solution

| User said | Solution |
|---|---|
| Wrong answer is worse than none; show the source | Retrieval gate (reranker relevance, or similarity + keyword fallback) refuses before generation. The model must cite each fact as `[n]`. A server-side **grounding guard** drops any sentence that has no valid citation or states a number that is not in the passage it cites. If nothing survives, the reply is "not found". Sources show file, section, page range and excerpt |
| Documents are private | The vector index is **partitioned by `user_id`** (sqlite-vec partition key), keyword search filters on `user_id`, and every chunk is re-joined to `documents.user_id` before use. Files live under `data/uploads/<userId>/`. `npm run eval` checks a second user can't list, retrieve or delete them |
| Newer version must win | Same filename replaces the old document in one transaction. A trigger removes its vector and keyword entries at the same time, and saved chat citations to it are scrubbed. Re-uploading identical bytes is a no-op (SHA-256) |
| Long PDFs with tables | Layout-aware extraction keeps table rows as `a \| b \| c`, detects headings by font size and numbering, and strips running headers/footers. Tables are chunked by row groups **with the header row repeated**. Every chunk carries a page range |
| Don't know what's in others' docs | Chunks carry their heading path (`Policy › 3. Home Office Stipend`), which is embedded and searchable; a short summary per document; prompt-injection text in documents is treated as data |
| Delete means gone | Deleting removes the file, the row, chunks (cascade) and both index entries (trigger), and scrubs excerpts from saved chats |

## Stack

- **Frontend**: Next.js (App Router) + Tailwind, port 3000
- **Backend**: Express + TypeScript, port 4000
- **Database**: SQLite via `node:sqlite`, with two extensions/modules:
  - **sqlite-vec** (`vec0`) — vector index, cosine distance, partitioned by user
  - **FTS5** — BM25 keyword index (porter stemming)
  No Docker, no external database: `npm install && npm run dev`.
- **Embeddings**: Gemini `gemini-embedding-001`, 1536 dims (`RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`)
- **Reranker**: local cross-encoder `Xenova/ms-marco-MiniLM-L-6-v2` (ONNX, 8-bit, ~23 MB) via `@huggingface/transformers`, in-process; downloaded once and cached
- **LLM** (answers only; summaries optional): Gemini `gemini-3.8-flash` with fallbacks, or Claude if `ANTHROPIC_API_KEY` is set. **At most one LLM call per question.**

## Data model

```
users       id, email UNIQUE, password_hash
documents   id, user_id, filename, stored_path, content_hash,
            status queued|processing|ready|failed, attempts, next_attempt_at,
            chunker_version, embed_space, pages, summary, error    UNIQUE(user_id, filename)
chunks      id INTEGER, document_id → documents ON DELETE CASCADE, user_id,
            idx, kind prose|table, heading_path, page_start, page_end, text
chunks_vec  vec0(user_id PARTITION KEY, embedding float[1536] cosine)   rowid = chunks.id
chunks_fts  fts5(text, heading_path, filename, user_id UNINDEXED)        rowid = chunks.id
messages    id, user_id, role, content, citations_json
```

A trigger on `chunks` deletes the matching `chunks_vec` and `chunks_fts` rows, so cascades from document deletes keep all three in sync. `PRAGMA user_version` drives migrations; the v1 → v2 migration keeps documents and re-indexes them from their stored files.

**Index versioning.** Each document records `chunker_version` and `embed_space` (`gemini:<model>:<dim>`). On startup, documents indexed by an older chunker or a different embedding model are re-queued automatically, and retrieval only ever compares vectors from the current space. Changing the embedding dimension rebuilds the vector table.

## Ingestion

1. **Upload**: PDF (magic bytes), TXT/Markdown (strict UTF-8, no NUL), max 25 MB. Stored under a random name.
2. **Queue**: the row is `queued`; the worker (2 concurrent jobs) claims it atomically with `UPDATE … RETURNING`.
   - Transient failures (429, 5xx, network) retry with backoff (5s, 30s, 2min; 4 attempts).
   - Permanent failures (corrupt, password-protected, scanned PDF) fail at once with a clear message; the UI offers **Retry**.
   - Jobs interrupted by a restart resume instead of failing; a job stuck in `processing` for 10 minutes is re-queued.
   - Embedding requests time out after 30s; the summary runs after the job, outside the worker slot.
3. **Extract**: pdfjs text items → lines by y-position; wide x-gaps become ` | ` cell separators. Body font size is inferred; larger or numbered/ALL-CAPS short lines become headings with a level. Repeated header/footer lines and page numbers are removed. Scanned PDFs (no text layer) are rejected.
4. **Chunk** (`CHUNKER_VERSION = 2`): sections follow the heading tree; prose ~1200 chars with ~200 char line overlap; tiny sections merge with the next; tables are split into row groups with the header repeated and a caption kept.
5. **Embed** the chunk with its context (`Document: file / Section: path`) in batches capped at 100 items and 40k characters.
6. **Index** chunks, FTS and vectors in **one transaction**, after re-checking the document wasn't deleted or replaced meanwhile. Then summarise (best-effort).

## Question flow (at most one LLM call)

1. **Queries**: the question; for follow-ups (starts with "and/what about…", uses "it/that/they…", or ≤ 5 words with history) also "previous question + question". No LLM rewrite: both are embedded in **one** request, and query embeddings are cached (LRU, 500).
2. **Hybrid search** per query: vector KNN (k=30, user partition) and BM25 (k=30, every term quoted so user text can't inject FTS syntax).
3. **Fuse** all lists with reciprocal-rank fusion (k=60); keep only ready documents in the current embedding space, within the user's document selection (validated as owned).
4. **Diversify**: drop near-duplicates (overlapping chunks), cap 4 chunks per document, keep 20.
5. **Rerank locally**: a cross-encoder scores each (question, section + passage) pair in ~20–150 ms on CPU. No API cost or rate limit. It loads in the background at startup; if it is unavailable or slower than 4 s, fused order and the similarity gate (`MIN_SCORE`, or a keyword hit) are used.
6. **Gate**: passages scoring below `MIN_RERANK_SCORE` (−6) are dropped. If none remain, the reply is "not found" with the closest matches and **no LLM call is made**. Calibration on `eval/questions.json`: answerable questions score ≥ −4.5, unrelated ones ≤ −8.8.
7. **Answer (the one LLM call)**: up to 6 passages in an `<evidence>` block marked untrusted, XML-escaped (tags and quotes) with file/section/page/type attributes; temperature 0, minimal thinking. Streamed to the browser as a *draft*.
8. **Grounding guard** on the complete text (line by line, sentence by sentence): citations must point to real passages, and every number must appear (compared by value) in a cited passage's text, section, file name or page; otherwise the sentence is removed. Uncited sentences are removed except list lead-ins and notes saying what is missing. No surviving citations → "not found". The **final** event replaces the draft, so only verified text is kept and saved.

**Streaming API** — `POST /api/chat/stream` returns Server-Sent Events: `delta` (draft text), then `final` (grounded message) or `error` (nothing saved). Errors before the stream starts are JSON with a status. Closing the connection cancels the LLM call; a cancelled or failed turn is never saved. One question in flight per user (409 otherwise). `POST /api/chat` returns the same final message as JSON.

**Failure handling** — errors are typed and shown honestly: provider quota used up → 429 "usage limit reached"; overloaded on every model → 503 "busy"; no answer in 45 s → 504; anything else → 502. Policy: a 429 moves straight to the next fallback model (quotas are per model), a 5xx retries once after 600 ms, other 4xx stop. Never a hopeless retry loop, and no model switch once text has been streamed.

**Latency budget** (typical): embed 0.3–0.9 s · search + rerank 0.05–0.2 s · first answer token ~1 s after that · full answer 2–4 s. Questions that fail the gate return in under a second with no LLM cost.

## Tests and evaluation

`npm test` (no API keys or quota needed) runs 29 tests: unit tests for the grounding guard, FTS query safety, follow-up detection, chunking and escaping, plus an end-to-end suite that boots the real backend on a throwaway database with deterministic fake AI providers (`NODE_ENV=test`, `AI_FAKE=1`, impossible to enable otherwise) and the real reranker: auth, validation, grounded answers, refusals without an LLM call, streaming, cancellation, per-user concurrency, document scoping, versioning, deletion, upload validation and cross-user privacy.


`npm run eval` (with the app running) creates two throwaway users and checks:
fact + correct-file citation for answerable questions, refusal for unanswerable ones, version replacement, deletion, and cross-user isolation. Results are written to `eval/results/latest.json`. Questions live in `eval/questions.json`.

## API

```
POST /api/auth/signup | login | logout     GET /api/auth/me
GET  /api/documents     POST /api/documents (multipart "file")
POST /api/documents/:id/retry               DELETE /api/documents/:id
POST /api/chat  { question, documentIds? }  GET|DELETE /api/chat/history
GET  /api/health
```

## Not built (on purpose)

- OCR for scanned PDFs (detected and reported instead)
- DOCX and other formats
- Sharing, version history (replace is enough)
- Streaming answers
- A separate worker process / external queue (the queue is durable in SQLite; the worker runs in the API process)

## Scale path

sqlite-vec does exact (brute-force) KNN within a user's partition — fast to ~100k chunks per user. Beyond that: Postgres + pgvector (HNSW) or Qdrant with the same `user_id` filter, Postgres full-text or OpenSearch for BM25, object storage for files, and the worker moved to its own process on a real queue. The retrieval code already separates search, fusion, rerank and gate, so each piece is swappable; the reranker can move to a GPU service or a hosted rerank API behind the same `rerankScores()` function.

## Risks

- PDF table and heading detection are heuristics; complex multi-column layouts can still interleave.
- The grounding guard can remove a correct sentence (e.g. a number the model computed). We prefer a shorter answer to a wrong one.
- Rerank thresholds are tuned on small sample documents.
- Document text is sent to Google (and to Anthropic if a Claude key is set).
- On the Gemini free tier (≈5 requests/min/model) a busy session hits rate limits; the app retries, falls back across models, and reports "AI service unavailable" rather than guessing.
- Prompt injection inside documents is reduced (untrusted evidence block, escaping, grounding guard) but not eliminated.
