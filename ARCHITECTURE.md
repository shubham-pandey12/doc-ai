# ViralLens Docs — Architecture

Users sign up, upload their own documents and chat with them. The chat is an **LLM agent**: the model reads the whole conversation, decides what the candidate is asking, and either replies directly or uses tools to search or read their documents, then answers in natural language. Facts about the documents cite their passages; when the documents don't cover something, the assistant says so in its own words.

```
upload ─► validate ─► store file ─► documents row (queued)
                                         │
                       durable worker ◄──┘  (resumes after restart, retries with backoff)
                          │
      extract (pdfjs, layout-aware) ─► structure-aware chunking ─► embed (Gemini)
                          │
          one transaction: chunks + FTS5 keyword index + sqlite-vec vector index ─► ready (searchable)

message + chat history + document list ─► LLM agent (up to 5 steps)
        ├─ conversation, general question, "make it shorter" ─► answers directly
        └─ needs the documents ─► calls a tool, reads the result, repeats if needed
              ├─ search_documents(query, documents?) ─► vector + keyword search ─► local rerank
              ├─ read_document(document)            ─► passages in reading order (summaries)
              └─ list_documents()                    ─► the user's library
        ─► natural answer with [n] citations ─► sources panel
```

## Requirements → solution

| User said | Solution |
|---|---|
| Behave like a real chatbot; show the source | The LLM is the brain: it interprets the question in context and chooses tools itself. Facts about the documents must come from tool results and cite them; sources show file, section, page range and excerpt. Figures not found in the cited passages are logged for evaluation |
| Questions are worded differently from documents | Vector search and the local reranker match paraphrases. The answer model checks whether the retrieved passages support an answer |
| Documents are private | The vector index is **partitioned by `user_id`** (sqlite-vec partition key), keyword search filters on `user_id`, and every chunk is re-joined to `documents.user_id` before use. Files live under `data/uploads/<userId>/`. `npm run eval` checks a second user can't list, retrieve or delete them |
| Newer version must win | Same filename replaces the old document in one transaction. A trigger removes its vector and keyword entries at the same time, and saved chat citations to it are scrubbed. Re-uploading identical bytes is a no-op (SHA-256) |
| Long PDFs with tables | Layout-aware extraction keeps table rows as `a \| b \| c`, detects headings by font size and numbering, and strips running headers/footers. Tables are chunked by row groups **with the header row repeated**. Every chunk carries a page range |
| Don't know what's in others' docs | Chunks carry their heading path (`Policy › 3. Home Office Stipend`), which is embedded and searchable. The summary intent reads opening sections and search hits as evidence |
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
- **LLM**: Gemini with configured model fallbacks, or Claude if `ANTHROPIC_API_KEY` is set. Conversation planning, retrieval rewriting, drafting, retries, and excerpt recovery share the per-turn provider request budget. Uploads make 0 LLM calls.

## Data model

```
users       id, email UNIQUE, password_hash
documents   id, user_id, filename, stored_path, content_hash,
            status queued|processing|ready|failed, attempts, next_attempt_at,
            chunker_version, embed_space, pages, error, replaces_id
            UNIQUE(user_id, filename) WHERE replaces_id IS NULL
chunks      id INTEGER, document_id → documents ON DELETE CASCADE, user_id,
            idx, kind prose|table, heading_path, page_start, page_end, text
chunks_vec  vec0(user_id PARTITION KEY, embedding float[1536] cosine)   rowid = chunks.id
chunks_fts  fts5(text, heading_path, filename, user_id UNINDEXED)        rowid = chunks.id
messages    id, user_id, role, content, citations_json
```

A trigger on `chunks` deletes matching vector and keyword rows when a document delete cascades. `PRAGMA user_version` drives migrations. The v5 upgrade keeps documents and their indexes, vacuums the database and truncates the WAL. Missing content hashes are recomputed from the stored files at startup.

**Index versioning.** Each document records `chunker_version` and `embed_space` (`gemini:<model>:<dim>`). On startup, documents indexed by an older chunker or a different embedding model are re-queued automatically, and retrieval only ever compares vectors from the current space. Changing the embedding dimension rebuilds the vector table.

## Ingestion

1. **Upload**: PDF (magic bytes), TXT/Markdown (strict UTF-8, no NUL), max 25 MB. Stored under a random name.
2. **Queue**: the row is `queued`; the worker (2 concurrent jobs) claims it atomically with `UPDATE … RETURNING`.
   - Transient failures (5xx, network) retry with backoff (5s, 30s, 2min; 4 attempts).
   - A **used-up quota** is not the document's fault: the job waits for it (re-checking hourly) without using up attempts.
   - Permanent failures (corrupt, password-protected, scanned PDF) fail at once with a clear message; the UI offers **Retry**.
   - Jobs interrupted by a restart resume instead of failing; a job stuck in `processing` for 10 minutes is re-queued.
3. **Extract**: pdfjs text items → lines by y-position; wide x-gaps become ` | ` cell separators. Body font size is inferred; larger or numbered/ALL-CAPS short lines become headings with a level. Repeated header/footer lines and page numbers are removed. Scanned PDFs (no text layer) are rejected.
4. **Chunk** (`CHUNKER_VERSION = 7`): sections follow the heading tree. Prose chunks target 1200 characters with about 200 characters of overlap. Tiny sections merge with the next and keep their heading in the text. PDF prose chunks stay within one page. A headerless PDF table inherits column labels when aligned rows have a continuation label or when the prior table reaches the page bottom and the new rows resemble its data. Table chunks repeat the header and contain data rows from a single page so citations identify the page with the evidence. Standalone one- or two-row layout blocks stay with the surrounding prose.
5. **Embed** the chunk with its context (`Document: file / Section: path`) in batches capped at 100 items and 40k characters. Re-indexing reuses the document's own vectors for unchanged chunks. Per-minute rate limits are waited out (indexing carries on); a daily quota is not.
6. **Index** chunks, FTS and vectors in **one transaction**, after re-checking the document wasn't deleted or replaced meanwhile. The document is now searchable.

## Question flow

0. **Agent prompt** (`backend/src/chat/agent.ts`): persona and rules, the document list (with the user's selection), the last 20 turns, the passages the previous cited answer used (so revisions can cite them again), the message, and the tool calls and results so far.
1. **The model decides**. It answers directly, or emits one tool call as `<tool>{json}</tool>`. A plain-text protocol is used instead of provider-native function calling so the same loop runs on Gemini, Claude and the test fake, and keeps the provider layer's quota, fallback and timeout handling. The first characters of each step are held back until it is clear whether they are a tool call or the answer; answer text is streamed as it is written.
2. **Tools** wrap the existing retrieval: `search_documents` runs hybrid search (vector KNN + BM25, RRF fusion, near-duplicate removal, per-document caps, local cross-encoder rerank; small scopes are read whole), `read_document` reads a document in order (sampled across it when it exceeds the input budget, with a coverage note), `list_documents` reads the library. All tools stay inside the user's partition and selection.
3. **Loop**: up to 5 model steps per message (the last step must answer). If a search finds nothing useful, the model searches again with different words or reads the whole document.
4. **Citations**: every passage shown to the model gets a stable number for the turn; the `[n]` it writes are mapped back to file, section and page for the sources panel. Figures in the answer that appear in no cited passage are logged.

**Streaming API** — `POST /api/chat/stream` returns Server-Sent Events. It sends `status` events for tool activity ("Searching documents…"), `delta` answer text, then the saved `final` message, or an `error`. Errors before the stream starts are JSON with a status. Closing the connection cancels the LLM call. One question can run at a time per user. `POST /api/chat` returns the same final message as JSON.

**Failure handling** — errors are typed and shown honestly: provider quota used up → 429 "usage limit reached"; overloaded on every model → 503 "busy"; no answer in 45 s → 504; anything else → 502. Policy: a 429 moves straight to the next fallback model (quotas are per model), a 5xx retries once after 600 ms, a model that sends nothing for 12 s is skipped, other 4xx stop. Models that failed cool down (quota: until the provider's retry time, max 1 h; stalls: 1 min), so a dead quota fails in under a second instead of being retried on every question. Once text has streamed, the response remains on the same model.

**Latency** (measured on the eval set, 22-core laptop CPU): retrieval p50 ≈ 0.6 s, p95 ≈ 0.8 s (query embedding ≈ 0.4 s, search + rerank ≈ 0.2–0.4 s); claim verification ≈ 0.1–0.2 s after the answer; first answer token ≈ 1 s after retrieval. Greetings and library questions: milliseconds. Unrelated questions: under 1 s, no LLM cost.

**Measured quality** (`npm run eval:retrieval`, 69 questions over 6 document types with search forced): 98% of answerable questions get the fact into the passages the LLM sees, **0% false refusals**, 100% routing accuracy for greetings/library/summary questions, and clearly off-topic questions are refused without an LLM call. Near-miss questions ("Q3 budget" when only Q1 exists, a phone number on a CV without one) reach the LLM by design; it and the grounding guard must refuse them.

## Tests and evaluation

- `npm test` (no API keys or quota) — Unit tests cover grounding, retrieval and intent rules, and provider limits. End-to-end tests run the backend against a disposable database and simulated providers. They cover planning, grounded replies and refusals, greeting shortcuts, streaming and cancellation, document scoping and cross-user privacy, and document ingestion and lifecycle.
- `npm run eval:retrieval` — retrieval and routing metrics per question type (recall, MRR, false refusals, unanswerable questions reaching the LLM, latency) over `eval/questions.json`: 69 questions, 6 document types (policy, budget table, meeting notes, CV, contract, runbook), phrased as lookups, paraphrases, keywords, indirect questions, follow-ups, summaries, comparisons, near-miss and off-topic refusals. Uses real embeddings, no chat-LLM calls. Embeddings of the sample files are cached on disk between runs.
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

sqlite-vec does exact (brute-force) KNN within a user's partition — fast to ~100k chunks per user. Beyond that: Postgres + pgvector (HNSW) or Qdrant with the same `user_id` filter, Postgres full-text or OpenSearch for BM25, object storage for files, and the worker moved to its own process on a real queue. The retrieval code already separates search, fusion, rerank and gate, so each piece is swappable; the reranker can move to a GPU service or a hosted API behind the same `rerankScores()` function. A larger local reranker (`mxbai-rerank-xsmall-v1`) ranked better in testing (MRR 0.97 vs 0.94) but took ~2.9 s per question on CPU; it becomes the right choice with a GPU.

## Risks

- PDF table and heading detection are heuristics; complex multi-column layouts can still interleave.
- The model writes the answer without a sentence-deleting checker, so it can occasionally misread a passage or skip a search it needed. Every fact shows its citation, and figures not found in cited passages are logged for evaluation.
- Agent quality depends on the model following the tool protocol: a small model may answer a document question from memory. Use a capable chat model (Gemini Flash or Claude Sonnet).
- Confidence thresholds are calibrated on 64 questions over 6 sample documents, with one embedding model and one reranker; changing either needs `npm run eval:retrieval` again.
- Document text is sent to Google (and to Anthropic if a Claude key is set).
- Free-tier quotas are small (≈20 answers per model per day, 1,000 embeddings per day). The app fails fast with a clear message, and uploads wait when the embedding quota is exhausted.
- Prompt injection inside documents is reduced (passages escaped and marked as untrusted data, a prompt rule never to follow them) but not eliminated.
