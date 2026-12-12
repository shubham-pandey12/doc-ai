# Configuration

The backend reads the repository-root `.env` and keeps values already set in the process environment. `npm start` creates the file from the example and the backend generates its session and key-encryption secrets if needed. A server-wide `GEMINI_API_KEY` is optional: users can also add their own key in **AI settings** after signing in. The defaults below are effective defaults when a variable is absent. Blank values in the example use the documented fallback where applicable. [Example file](../.env.example)

| Variable | Default | Required | What it controls |
| --- | --- | --- | --- |
| `PORT` | `4000` | No | Backend HTTP port. Must be a positive integer. |
| `HOST` | `127.0.0.1` | No | Backend bind address. The frontend launched by `npm start` binds to loopback. |
| `LOG_LEVEL` | `info` | No | Minimum backend log level. Accepts `debug`, `info`, `warn` or `error`. |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | No | Allowed frontend origin and the frontend port used by the launcher. A localhost or 127.0.0.1 origin also allows its loopback counterpart. |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | No | Public backend URL used by the frontend. Next.js takes it from the process or root `.env` at build time. |
| `JWT_SECRET` | Generated into `DATA_DIR/jwt-secret` | No | Signs session tokens. When blank, the backend creates a random secret on first start and reuses it. If set, it needs at least 32 characters and weak placeholders are rejected. |
| `KEY_ENCRYPTION_SECRET` | Generated into `DATA_DIR/key-encryption-secret` | No | Encrypts per-user Gemini API keys at rest (AES-256-GCM). When blank, the backend creates a random secret on first start and reuses it. If set, it needs at least 32 characters and weak placeholders are rejected. The generated file sits in `DATA_DIR` beside the database: a leaked database alone doesn't expose saved keys, but a copy of the whole `DATA_DIR` does. To avoid that, set this variable from somewhere outside `DATA_DIR`. |
| `GEMINI_API_KEY` | Empty | No (optional fallback) | Server-wide Gemini key used when a signed-in user has not saved their own key in Settings. Either a user key or this server key is needed for indexing and chat. |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | No | Gemini embedding model. A model change requeues indexed documents on startup. |
| `GEMINI_EMBEDDING_DIM` | `1536` | No | Positive integer for embedding size. Changing it rebuilds the vector table and queues re-indexing. |
| `GEMINI_CHAT_MODEL` | `gemini-3.5-flash-lite` | No | Primary Gemini generation model when Claude is disabled. |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.1-flash-lite,gemini-3.5-flash` | No | Comma-separated Gemini alternatives, tried in order when the primary model is unavailable under the provider retry policy. |
| `ANTHROPIC_API_KEY` | Empty | Only for Claude | Enables Claude for generation. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | No | Claude generation model. Used when the Anthropic key is set. |
| `RERANKER` | `local` | No | `local` enables cross-encoder reranking. `off` uses fused retrieval order when ranking is needed. |
| `RERANKER_MODEL` | `Xenova/ms-marco-MiniLM-L-6-v2` | No | Model loaded by the local reranker. |
| `RERANKER_THREADS` | `4` | No | CPU threads for intra-operation reranker execution. Accepts integers from 1 to 64. |
| `MODELS_DIR` | `<DATA_DIR>/models` | No | Model cache location. |
| `MIN_RERANK_SCORE` | `-9` | No | Reranker score threshold used to judge ranked evidence. |
| `MIN_SCORE` | `0.6` | No | Vector similarity threshold used to judge ranked evidence. Accepts 0 through 1. |
| `EMBED_CACHE_PATH` | Empty (disabled) | No | Persistent embedding cache file for development or evaluation. Ignored in production. Use it only with sample data. |
| `DATA_DIR` | Repository-root `data/` | No | Directory for `app.db` and uploads. |
| `DEV_ADMIN_EMAIL` | Empty | Only for the development login | Email for the local development account. |
| `DEV_ADMIN_PASSWORD` | Empty | Only for the development login | Password for the local development account. Must be at least eight characters to enable it. |

Relative `DATA_DIR`, `MODELS_DIR` and `EMBED_CACHE_PATH` overrides resolve from the backend's working directory. With `npm start`, that directory is `backend/`. Set `PORT` and `NEXT_PUBLIC_API_URL` together when changing the backend port. The launcher rebuilds the frontend when the public API URL changes.

## Development login

Set both `DEV_ADMIN_EMAIL` and `DEV_ADMIN_PASSWORD`, then restart the backend. The sign-in page offers the shortcut only when the backend runs outside production and binds to a loopback host. The public development-credentials route returns the configured email and password while enabled. Use a password reserved for local development.

## Additional backend settings

| Variable | Default | Required | What it controls |
| --- | --- | --- | --- |
| `NODE_ENV` | `development` in backend config | No | Production disables development credentials and the persistent embedding cache, and sets the session cookie's Secure flag. |
| `WHOLE_CONTEXT_MAX_CHARS` | `24000` | No | Maximum size of a whole-scope search result. Set to `0` to exercise ranked retrieval for search requests. |
| `AI_FAKE` | `0` | No | Set to `1` with `NODE_ENV=test` to enable deterministic test embeddings and answers. |
