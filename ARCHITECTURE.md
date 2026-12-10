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

question ─► condense follow-up ─► vector KNN (40) + BM25 (40) ─► RRF fusion ─► dedupe / per-doc cap
        ─► LLM rerank (when needed) ─► confidence gate ─► grounded answer ─► grounding guard ─► sources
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
- **LLM** (rerank, answers, summaries, query rewrite): Gemini `gemini-3.8-flash` with fallbacks, or Claude if `ANTHROPIC_API_KEY` is set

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

## Question flow

1. **Condense**: with history, the follow-up is rewritten into a standalone search query (8s timeout; falls back to the raw question).
2. **Hybrid search**: vector KNN (k=40, user partition) and BM25 (k=40, quoted terms, so user text can't inject FTS syntax).
3. **Fuse** with reciprocal-rank fusion (k=60), filter to ready documents in the current embedding space (and the user's document selection).
4. **Diversify**: drop near-duplicates (overlapping chunks), cap 4 chunks per document, keep 15.
5. **Rerank** (`RERANK=auto`: only when there are more than 6 candidates): the LLM scores each passage 0–10 as JSON, 12s timeout. On failure, fused order is used.
6. **Gate**: with rerank, passages scoring < 5 are dropped and an empty set means "not found" with no generation call. Without rerank, "not found" when best similarity < `MIN_SCORE` and no keyword match.
7. **Answer**: passages go in an `<evidence>` block marked untrusted, HTML-escaped so a document can't close the tag, with file/section/page/type attributes. Gemini runs at temperature 0. Every LLM call has a timeout that also cancels pending retries.
8. **Grounding guard** (line by line, sentence by sentence): citations must point to real passages, and every number must appear (compared by value) in a cited passage's text, section, file name or page; otherwise the sentence is removed. Uncited sentences are removed except list lead-ins and notes saying what is missing; lead-ins left empty are removed too. No surviving citations → "not found" with the closest matches shown.

## Evaluation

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

sqlite-vec does exact (brute-force) KNN within a user's partition — fast to ~100k chunks per user. Beyond that: Postgres + pgvector (HNSW) or Qdrant with the same `user_id` filter, Postgres full-text or OpenSearch for BM25, object storage for files, and the worker moved to its own process on a real queue. The retrieval code already separates search, fusion, rerank and gate, so each piece is swappable.

## Risks

- PDF table and heading detection are heuristics; complex multi-column layouts can still interleave.
- The grounding guard can remove a correct sentence (e.g. a number the model computed). We prefer a shorter answer to a wrong one.
- Rerank thresholds are tuned on small sample documents.
- Document text is sent to Google (and to Anthropic if a Claude key is set).
- On the Gemini free tier (≈5 requests/min/model) a busy session hits rate limits; the app retries, falls back across models, and reports "AI service unavailable" rather than guessing.
- Prompt injection inside documents is reduced (untrusted evidence block, escaping, grounding guard) but not eliminated.
