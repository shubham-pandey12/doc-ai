# Architecture

ViralLens Docs is an npm-workspaces monorepo. The Next.js frontend handles authentication, the document library and chat. The Express backend manages sessions, ingestion, retrieval, model calls and persistence. SQLite, uploaded files and the reranker cache live on the backend machine.

## Stack

| Layer | Implementation |
| --- | --- |
| Frontend | Next.js 15 App Router, React and Tailwind CSS. |
| Backend | Express and TypeScript. The ingestion worker runs in the API process. |
| Storage | `node:sqlite` in WAL mode, FTS5 with Porter stemming, and sqlite-vec with cosine distance and a user partition key. |
| PDF extraction | pdf.js text and layout extraction. |
| AI | Gemini for embeddings, Gemini with model fallbacks for generation, or Claude for generation when configured. |
| Reranking | Transformers.js runs an 8-bit ONNX cross-encoder on the server CPU. |

## Data model

| Table | What it stores |
| --- | --- |
| `users` | Account ID, unique case-insensitive email, password hash and chat-clear timestamp. |
| `documents` | Owner, filename, stored path, content hash, indexing state and retry metadata. A partial unique index permits one live row per user and filename. A staged upload points to the live row through `replaces_id`. |
| `chunks` | Document and user IDs, sequence, prose or table kind, heading path, page range and text. Document deletion cascades to chunks. |
| `chunks_fts`, `chunks_vec` | Keyword and vector rows keyed by chunk ID. A chunk-delete trigger removes both index entries. Keyword queries filter by user, and the vector index partitions by user. |
| `messages` | Owner, role, content, timestamp and saved citation metadata. An answer's `reply_to` links it to its question. |
| `user_gemini_keys` | Per-user encrypted Gemini API key (`encrypted_key`, `iv`, `auth_tag`), last 4 characters (`key_last4`), and preferred answer `model`. Cascades on user deletion. |
| `meta`, `file_deletions` | The current embedding dimension and a queue for unlinking files after a database transaction. |

Uploads live under `<DATA_DIR>/uploads/<userId>/` with generated filenames. Retrieval checks ownership at the document and chunk level. [Configuration](CONFIGURATION.md)

## Ingestion pipeline

```mermaid
flowchart TD
    A["Authenticated upload"] --> B["Validate file and hash bytes"]
    B --> C{"Same bytes as ready version?"}
    C -->|Yes| D["Return existing document"]
    C -->|No| E["Store file and queue document in SQLite"]
    E --> F["Worker claims queued job"]
    F --> G["Extract text, headings and tables"]
    G --> H["Create page-aware chunks"]
    H --> I["Embed contextualized chunks with Gemini"]
    I --> J["Write chunks, FTS5 and vectors in one transaction"]
    J --> K["Mark ready and activate any staged replacement"]
```

- The worker runs up to two jobs at once and resumes interrupted jobs at startup. Each job resolves the Gemini key for the document's `user_id` (user's saved key first, then `GEMINI_API_KEY` from `.env`), never reusing another user's key. If neither exists, the job fails with a user-facing message and is automatically requeued when that user saves a key in Settings. Transient failures retry with backoff. Quota exhaustion can defer a job without using an attempt. Unreadable or scanned PDFs can fail with a user-facing error.
- PDF extraction uses text positions to identify reading order, headings and table columns and to remove repeated headers and footers. Prose chunks carry heading and page information. Table chunks repeat column labels when a continuation is recognized and cite the page with the data rows.
- Embedding input includes the filename and section. The worker can reuse a document's vectors for unchanged chunks. It records `chunker_version` and `embed_space` and requeues ready documents when either changes. A dimension change rebuilds the vector table.
- A staged upload replaces the indexed version when its new index is ready. The transaction removes the previous index entries and marks citations to that version outdated, clearing their excerpts.
- Deleting a live document also discards its staged replacement and purges saved answers that cite its versions or list it in a library overview, along with their questions. The database records the file unlink for retry. SQLite secure deletion and a WAL checkpoint apply to local storage. FTS5 secure deletion is enabled when available.

## Question and answer flow

```mermaid
flowchart TD
    A["Authenticated question and optional document selection"] --> B["Load recent usable history and library context"]
    B --> C["Model step"]
    C --> D{"Tool call or answer?"}
    D -->|Tool call| E["List documents, search passages or read a document"]
    E --> F["Return results and number evidence passages"]
    F --> C
    D -->|Answer| G["Resolve citations and check that context is still valid"]
    G --> H["Save question and answer together"]
    H --> I["Return final message with sources"]
```

The agent prompt limits factual answers to uploaded documents. Greetings, library questions and revisions of previous answers are supported. When evidence is missing, the model should explain that. It can try another search or read a document when the first results are incomplete.

`search_documents` can include a small eligible scope in full. Ranked retrieval fuses vector matches and FTS5 results, then applies a local reranker when available. Keyword retrieval can still run when query embeddings fail. `read_document` returns passages in reading order and samples long documents, with a note when coverage is incomplete. `list_documents` shows the library.

The agent has up to five model steps and a shared budget of 12 provider requests within that loop. It parses tool calls using a text protocol shared by both providers and the test fake. The backend resolves citation numbers and checks that evidence and recent history are still available before saving. The frontend streams status and draft text before displaying the saved answer and any later follow-ups. [Chat API](API.md#chat)

## Per-user Gemini keys

Users can save their own Gemini API key and choose a supported v1 answer model in **AI settings** (`/api/settings/gemini`). Keys are encrypted at rest in `user_gemini_keys` with AES-256-GCM using a 32-byte key derived from `KEY_ENCRYPTION_SECRET` (auto-generated into `DATA_DIR/key-encryption-secret` when unset). Full keys are never logged, never returned to the browser (only `keyLast4` is returned), never placed in URLs, and never included in error messages.

Every embedding and answer call resolves the key per user, per request: the signed-in user's saved key (or the document owner's key in the background worker) takes precedence, falling back to the server's `GEMINI_API_KEY` from `.env`, or failing with a plain `UserFacingError` (`"Add your Gemini key in Settings"`). Model cooldowns are scoped per key fingerprint so one user's quota does not affect another.

## Scale path

The vector index scans a user's partition. If larger libraries need better latency, measure retrieval and consider a user-scoped approximate index such as pgvector with HNSW or Qdrant. The keyword index could move to Postgres full-text search or OpenSearch. Object storage and a separate queue and worker could take file storage and ingestion out of the API process. Search, fusion and reranking are separate stages that can be measured independently.
