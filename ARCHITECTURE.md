# ViralLens Docs — Architecture

Users sign up, upload their own documents and chat with them. Answers come **only** from that user's documents, every factual sentence carries a citation, and when the documents don't contain the answer the app says "I couldn't find this in your documents."

```
upload ─► validate ─► store file ─► documents row (queued)
                                         │
                       durable worker ◄──┘  (resumes after restart, retries with backoff)
                          │
      extract (pdfjs, layout-aware) ─► structure-aware chunking ─► embed (Gemini)
                          │
          one transaction: chunks + FTS5 keyword index + sqlite-vec vector index ─► ready (searchable)
                          │
          background enrichment (cheap LLM, own quota): profile + "questions each chunk answers" ─► indexed

question ─► intent (rules, µs)
             ├─ greeting / "what documents do I have?" ─► answered directly: no search, no LLM
             ├─ summary ("summarise the contract")    ─► the document's opening + best hits ─┐
             └─ lookup / comparison ─► embed (1 request) ─► per query: vector KNN + BM25       │
                    + indexed-question KNN ─► RRF fusion ─► dedupe ─► local rerank (order)    │
                    ─► confidence from all signals ─► none: "not found", no LLM call           │
                                                       └─ otherwise ──────────────────────────┤
        ONE streamed LLM call (decides answerability, matches by meaning) ◄────────────────────┘
        ─► grounding guard (citations, numbers) + local claim verifier (contradictions) ─► answer
```

## Requirements → solution

| User said | Solution |
|---|---|
| Wrong answer is worse than none; show the source | Questions unrelated by every signal are refused before generation. Otherwise the model answers only from cited passages, a server-side **grounding guard** drops sentences with no valid citation or with a number not in the cited passage, and a local **claim verifier** drops sentences the cited passage contradicts. If nothing survives, the reply is "not found". Sources show file, section, page range and excerpt |
| Questions are worded differently from documents | The LLM, not a word-matching model, decides whether passages answer the question. At upload, enrichment indexes the questions each chunk answers in everyday words, so "college" finds "Institute of Technology" |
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
- **Local models** (ONNX, 8-bit, CPU, in-process via `@huggingface/transformers`; downloaded once):
  - reranker `Xenova/ms-marco-MiniLM-L-6-v2` (~23 MB) — orders search results
  - claim verifier `Xenova/nli-deberta-v3-xsmall` (~90 MB) — natural-language inference
- **LLM**: Gemini `gemini-3.8-flash` with fallbacks, or Claude if `ANTHROPIC_API_KEY` is set. **At most one LLM call per question.** Enrichment uses a separate cheap model (`gemini-3.5-flash-lite`) so it never spends the answer model's quota.

## Data model

```
users       id, email UNIQUE, password_hash
documents   id, user_id, filename, stored_path, content_hash,
            status queued|processing|ready|failed, attempts, next_attempt_at,
            chunker_version, embed_space, pages, summary, error,
            doc_type, enrichment none|pending|running|done|failed,
            enrich_attempts, next_enrich_at                         UNIQUE(user_id, filename)
chunks      id INTEGER, document_id → documents ON DELETE CASCADE, user_id,
            idx, kind prose|table, heading_path, page_start, page_end, text
chunks_vec  vec0(user_id PARTITION KEY, embedding float[1536] cosine)   rowid = chunks.id
chunks_fts  fts5(text, heading_path, filename, user_id UNINDEXED)        rowid = chunks.id
chunk_questions  id, chunk_id → chunks ON DELETE CASCADE, user_id, text
questions_vec    vec0(user_id PARTITION KEY, embedding float[1536] cosine)   rowid = chunk_questions.id
messages    id, user_id, role, content, citations_json
```

Triggers on `chunks` and `chunk_questions` delete the matching vector and keyword rows, so cascades from document deletes keep every index in sync. `PRAGMA user_version` drives migrations: v1 → v2 keeps documents and re-indexes them; v2 → v3 adds the enrichment columns and tables in place. Missing content hashes are recomputed from the stored files at startup.

**Index versioning.** Each document records `chunker_version` and `embed_space` (`gemini:<model>:<dim>`). On startup, documents indexed by an older chunker or a different embedding model are re-queued automatically, and retrieval only ever compares vectors from the current space. Changing the embedding dimension rebuilds the vector table.

## Ingestion

1. **Upload**: PDF (magic bytes), TXT/Markdown (strict UTF-8, no NUL), max 25 MB. Stored under a random name.
2. **Queue**: the row is `queued`; the worker (2 concurrent jobs) claims it atomically with `UPDATE … RETURNING`.
   - Transient failures (5xx, network) retry with backoff (5s, 30s, 2min; 4 attempts).
   - A **used-up quota** is not the document's fault: the job waits for it (re-checking hourly) without using up attempts.
   - Permanent failures (corrupt, password-protected, scanned PDF) fail at once with a clear message; the UI offers **Retry**.
   - Jobs interrupted by a restart resume instead of failing; a job stuck in `processing` for 10 minutes is re-queued.
3. **Extract**: pdfjs text items → lines by y-position; wide x-gaps become ` | ` cell separators. Body font size is inferred; larger or numbered/ALL-CAPS short lines become headings with a level. Repeated header/footer lines and page numbers are removed. Scanned PDFs (no text layer) are rejected.
4. **Chunk** (`CHUNKER_VERSION = 3`): sections follow the heading tree; prose ~1200 chars with ~200 char line overlap; tiny sections merge with the next **and keep their heading in the text** ("Education", "Fees"); tables (3+ rows) are split into row groups with the header repeated and a caption kept. One- or two-row "tables" are **layout lines** ("Company | City", "Role | Dates" in CVs, letterheads, invoices) and stay with the text below them.
5. **Embed** the chunk with its context (`Document: file / Section: path`) in batches capped at 100 items and 40k characters. Re-indexing reuses the document's own vectors for unchanged chunks. Per-minute rate limits are waited out (indexing carries on); a daily quota is not.
6. **Index** chunks, FTS and vectors in **one transaction**, after re-checking the document wasn't deleted or replaced meanwhile. The document is now searchable.
7. **Enrich** (background, best-effort, `ENRICHMENT=on`): one LLM call per ~30k characters (capped at 8 per document) writes the document's type, title and summary, and up to 4 questions per chunk phrased the way people ask ("Which college did she attend?"). The questions are embedded into `questions_vec`. It runs one document at a time, after pending uploads, on `ENRICHMENT_MODEL`. Failures retry (1 min, 10 min, 1 h; 4 attempts), quota waits don't count, and results are discarded if the document changed meanwhile.

## Question flow (at most one LLM call)

0. **Intent** (rule-based, microseconds, tested): greetings get a short reply and library questions ("what documents do I have?") are answered from the database, both with **no search and no LLM call**. Summary requests read the target document's opening sections plus its best search hits. Comparisons search each compared item separately. A document named in the question ("…in the contract") gets its chunks ranked up. Anything not clearly recognised is a normal lookup, so a wrong guess degrades gracefully.
1. **Queries**: the question; for follow-ups (starts with "and/what about…", uses "it/that/they…", or ≤ 5 words with history) also "previous question + question". No LLM rewrite: all queries are embedded in **one** request, and query embeddings are cached (LRU, 500).
2. **Hybrid search** per query: vector KNN over chunks, KNN over the **indexed questions** (enrichment), and BM25 (every term quoted so user text can't inject FTS syntax). All partitioned/filtered by user.
3. **Fuse** all lists with reciprocal-rank fusion (k=60); keep only ready documents in the current embedding space, within the user's document selection (validated as owned).
4. **Diversify**: drop near-duplicates (overlapping chunks), cap 4 chunks per document (6 for comparisons), keep 12.
5. **Rerank locally** (ordering only): a cross-encoder scores each (question, section + passage) pair, ~30 ms per passage on 4 CPU threads. Falls back to fused order if unavailable or slower than 4 s.
6. **Confidence**: *high* if the best passage clearly answers (rerank ≥ 0); *none* only when **every** signal says unrelated (rerank < −9 **and** similarity < 0.60 **and** no indexed question ≥ 0.80) → "not found" with the closest matches, **no LLM call**; otherwise *medium* and the LLM decides. Why: on the eval set, an answerable paraphrase ("work from another country" vs "international remote work") scored −10.1 on the reranker while an unanswerable one scored −10.9, and similarity ranges overlap too. No single cheap signal separates them; meaning does.
7. **Answer (the one LLM call)**: up to 6 passages (8 for comparisons) in an `<evidence>` block marked untrusted, XML-escaped, with file/section/page/type attributes. The model is told the passages may be unrelated and to match by meaning ("college" = "Institute of Technology"); summaries get a summary task. Temperature 0, minimal thinking. Streamed as a *draft*.
8. **Grounding guard** on the complete text (line by line, sentence by sentence): citations must point to real passages; every number must appear (compared by value) in a cited passage's text, section, file name or page; and the local **claim verifier** removes sentences a cited passage contradicts (probability ≥ 0.7; it never requires proof, because small NLI models miss correct claims that need wider context). Uncited sentences are removed except list lead-ins and notes saying what is missing. No surviving citations → "not found". The **final** event replaces the draft, so only verified text is kept and saved.

**Streaming API** — `POST /api/chat/stream` returns Server-Sent Events: `delta` (draft text), then `final` (grounded message) or `error` (nothing saved). Errors before the stream starts are JSON with a status. Closing the connection cancels the LLM call; a cancelled or failed turn is never saved. One question in flight per user (409 otherwise). `POST /api/chat` returns the same final message as JSON.

**Failure handling** — errors are typed and shown honestly: provider quota used up → 429 "usage limit reached"; overloaded on every model → 503 "busy"; no answer in 45 s → 504; anything else → 502. Policy: a 429 moves straight to the next fallback model (quotas are per model), a 5xx retries once after 600 ms, a model that sends nothing for 12 s is skipped, other 4xx stop. Models that failed cool down (quota: until the provider's retry time, max 1 h; stalls: 1 min), so a dead quota fails in under a second instead of being retried on every question. No model switch once text has been streamed; background calls (enrichment) restart a broken-off response instead.

**Latency** (measured on the eval set, 22-core laptop CPU): retrieval p50 ≈ 0.6 s, p95 ≈ 0.8 s (query embedding ≈ 0.4 s, search + rerank ≈ 0.2–0.4 s); claim verification ≈ 0.1–0.2 s after the answer; first answer token ≈ 1 s after retrieval. Greetings and library questions: milliseconds. Unrelated questions: under 1 s, no LLM cost.

**Measured quality** (`npm run eval:retrieval`, 64 questions over 6 document types, before enrichment): 98% of answerable questions get the fact into the passages the LLM sees, **0% false refusals**, 100% routing accuracy for greetings/library/summary questions, and clearly off-topic questions are refused without an LLM call. Near-miss questions ("Q3 budget" when only Q1 exists, a phone number on a CV without one) reach the LLM by design; it and the grounding guard must refuse them.

## Tests and evaluation

- `npm test` (no API keys or quota) — 47 tests. Unit: grounding guard, claim-verification plumbing, FTS query safety, follow-up detection, intent routing, layout-aware chunking, enrichment output parsing, quota/rate-limit handling, escaping. End-to-end: boots the real backend on a throwaway database with deterministic fake AI providers (`NODE_ENV=test`, `AI_FAKE=1`, impossible to enable otherwise) and the real local models: auth, validation, grounded answers, refusals without an LLM call, greetings and library questions without an LLM call, summaries, background enrichment, streaming, cancellation, per-user concurrency, document scoping, versioning, deletion, upload validation and cross-user privacy.
- `npm run eval:retrieval` — retrieval and routing metrics per question type (recall, MRR, false refusals, unanswerable questions reaching the LLM, latency) over `eval/questions.json`: 64 questions, 6 document types (policy, budget table, meeting notes, CV, contract, runbook), phrased as lookups, paraphrases, keywords, indirect questions, follow-ups, summaries, comparisons, near-miss and off-topic refusals. Uses real embeddings, no chat-LLM calls (`ENRICHMENT=on` adds ~6 cheap calls). Embeddings of the sample files are cached on disk between runs.
- `npm run eval` (app running) — full answers through the API: fact + correct-file citation, refusals, versioning, deletion and cross-user isolation; `EVAL_TYPES=` selects question types (the full set needs ~60 LLM calls).

## API

```
POST /api/auth/signup | login | logout     GET /api/auth/me
GET  /api/documents     POST /api/documents (multipart "file")
POST /api/documents/:id/retry               DELETE /api/documents/:id
POST /api/chat  { question, documentIds? }  POST /api/chat/stream (SSE)
GET|DELETE /api/chat/history
GET  /api/health
```

## Not built (on purpose)

- OCR for scanned PDFs (detected and reported instead)
- DOCX and other formats
- Sharing, version history (replace is enough)
- A separate worker process / external queue (the queue is durable in SQLite; the worker runs in the API process)

## Scale path

sqlite-vec does exact (brute-force) KNN within a user's partition — fast to ~100k chunks per user. Beyond that: Postgres + pgvector (HNSW) or Qdrant with the same `user_id` filter, Postgres full-text or OpenSearch for BM25, object storage for files, and the worker moved to its own process on a real queue. The retrieval code already separates search, fusion, rerank and gate, so each piece is swappable; the reranker and verifier can move to a GPU service or hosted APIs behind the same `rerankScores()` / `findContradictions()` functions. A larger local reranker (`mxbai-rerank-xsmall-v1`) ranked better in testing (MRR 0.97 vs 0.94) but took ~2.9 s per question on CPU; it becomes the right choice with a GPU.

## Risks

- PDF table and heading detection are heuristics; complex multi-column layouts can still interleave.
- The grounding guard can remove a correct sentence (e.g. a number the model computed). We prefer a shorter answer to a wrong one.
- The claim verifier is a small model: it misses contradictions that need table reasoning ("approved" vs a row saying "Under Review") and only acts on clear contradictions.
- Confidence thresholds are calibrated on 64 questions over 6 sample documents, with one embedding model and one reranker; changing either needs `npm run eval:retrieval` again.
- Intent routing is rule-based (English). Unrecognised phrasings fall back to a normal search, which is safe but may miss the better handling (e.g. a summary).
- Enrichment questions are LLM-written: a wrong question could pull an unrelated chunk into the candidates. It only affects which passages the LLM sees; the answer is still grounded and checked.
- Document text is sent to Google (and to Anthropic if a Claude key is set).
- Free-tier quotas are small (≈20 answers per model per day, 1,000 embeddings per day). The app fails fast with a clear message, uploads wait for the quota instead of failing, and enrichment uses a separate model's quota, but a busy demo can still exhaust them.
- Prompt injection inside documents is reduced (untrusted evidence block, escaping, grounding guard, verifier) but not eliminated.
