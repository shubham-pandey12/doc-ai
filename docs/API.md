# API

The examples use the default backend URL, `http://localhost:4000`. Run the curl commands from the repository root in a POSIX-compatible shell. Signup and login write the `token` cookie to `cookies.txt` in these examples. Use that cookie on authenticated routes. The cookie is HTTP-only, SameSite=Lax, and Secure when the backend runs with `NODE_ENV=production`.

For examples that use `$DOCUMENT_ID`, set it to the `id` from an upload or document list response. Run the upload example and wait for indexing before trying the chat examples.

Errors use `{ "error": string }` unless a chat error code is documented below. Authenticated routes return `401` for a missing or invalid token. Browser writes from an unexpected `Origin` get `403`. JSON parser errors can return `400` for malformed JSON or `413` for an oversized body. Unexpected errors passed to the central handler return a generic `500`. Timestamps are Unix milliseconds.

## Authentication

### `POST /api/auth/signup`

Public. Body is JSON with `email` and `password`. The email must be valid and is trimmed and lowercased. The password must have at least eight characters and at most 72 UTF-8 bytes.

Returns `201 { user: { id, email } }` and sets the session cookie. Errors are `400` for invalid input, `409` if signup is refused for an existing email, and `429` when the shared signup/login limit of ten attempts per IP in 15 minutes is reached. Unexpected failures return `500`.

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"email":"reviewer@example.test","password":"review-password-1"}' \
  http://localhost:4000/api/auth/signup
```

### `POST /api/auth/login`

Public. Body is the same credentials JSON as signup. Returns `200 { user: { id, email } }` and sets the session cookie. Errors are `400` for invalid input, `401` for incorrect credentials, `429` for the shared limit, and `500` for unexpected failures.

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"email":"reviewer@example.test","password":"review-password-1"}' \
  http://localhost:4000/api/auth/login
```

### `POST /api/auth/logout`

Public. No body. Clears the session cookie and returns `200 { ok: true }`, including when already signed out. The handler has no route-specific error response.

```bash
curl -X POST -b cookies.txt -c cookies.txt http://localhost:4000/api/auth/logout
```

### `GET /api/auth/dev-credentials`

Public when enabled. No body. Returns `200 { credentials: { email, password } }` if the local development login is enabled. Otherwise returns `404`. [Development login settings](CONFIGURATION.md#development-login)

```bash
curl http://localhost:4000/api/auth/dev-credentials
```

### `GET /api/auth/me`

Cookie optional. No body. Returns `200 { user: { id, email } }` for an existing signed-in user or `200 { user: null }` otherwise. Unexpected lookup failures return `500`.

```bash
curl -b cookies.txt http://localhost:4000/api/auth/me
```

## Documents

All routes in this section require the session cookie. A `Document` has `id`, `filename`, `status`, `pages`, `error`, `createdAt`, and `replacesId`. Status is `processing`, `ready` or `failed`. Queued jobs are reported as `processing`. The page count, error message and ID of the live document being replaced may be `null`.

### `GET /api/documents`

No body. Returns `200 { documents: Document[] }` for the signed-in user, newest first. Errors are `401` and `500`.

```bash
curl -b cookies.txt http://localhost:4000/api/documents
```

### `POST /api/documents`

Body is `multipart/form-data` with one `file` part. Limit is 25 MiB. The server checks the PDF signature or validates UTF-8 without NUL bytes for TXT and Markdown.

Returns `201 { document: Document, replaced: boolean, staged: boolean }`. `replaced` means a same-name live row existed. `staged` means the previous indexed version stays active while this upload is processed. Identical bytes under a ready filename return `200 { document: Document, unchanged: true }`.

Errors are `400` for a missing, malformed or unsupported upload, `401` for authentication, `413` for the file limit, `503` when embeddings are disabled by a missing key, and `500` for unexpected failures.

```bash
curl -b cookies.txt -F 'file=@samples/sample-runbook.txt' http://localhost:4000/api/documents
```

### `POST /api/documents/:id/retry`

No body. Requeues an owned failed document and returns `200 { document: Document }` with status `processing`. Errors are `401`, `404` for an absent or unowned document, `409` if its status is other than failed, `410` if the stored file is gone, `503` if embeddings are unavailable because the key is missing, and `500` for unexpected failures.

```bash
curl -X POST -b cookies.txt "http://localhost:4000/api/documents/$DOCUMENT_ID/retry"
```

### `DELETE /api/documents/:id`

No body. Pass `?staged=true` to delete only if the row is still a staged replacement. Deleting a live document also cancels its pending replacement. Returns `200 { ok: true, removedMessages: number, deletedDocumentIds: string[] }`. Errors are `401`, `404` for an absent or unowned document, `409` if the staged-only target is now live, and `500` for unexpected failures.

```bash
curl -X DELETE -b cookies.txt "http://localhost:4000/api/documents/$DOCUMENT_ID"
```

## Chat

All routes in this section require the session cookie. A `Message` has `id`, `role` (`user` or `assistant`), `content`, `sources`, and `createdAt`. Assistant messages may include `followUps: string[]`. A source has `n`, `documentId`, `filename`, `page` and `excerpt`. Page and excerpt may be `null`. Optional fields are `pageEnd`, `section`, `kind` (`prose` or `table`), `deleted`, and `outdated`.

### `POST /api/chat`

Body is JSON with `question` (1–2,000 characters after trimming) and optional `documentIds` (at most 200 strings of 1–100 characters). Every selected ID must refer to a ready document owned by the user. Omitting the selection or passing an empty list uses the user's library.

Returns `200 { message: Message }`. Authentication and middleware errors follow the common format. Chat errors use `{ error, code }` and the statuses below.

```bash
curl -b cookies.txt -H 'Content-Type: application/json' \
  -d '{"question":"Who should I escalate payments incidents to?"}' \
  http://localhost:4000/api/chat
```

### `POST /api/chat/stream`

Body and authentication match the JSON chat route. Validation, missing-key and busy errors before the stream opens are JSON. After it opens, HTTP stays `200` with `Content-Type: text/event-stream`, and errors are sent as events.

| Event | JSON data |
| --- | --- |
| `status` | `{ kind: "tool", tool: string, label: string }` |
| `delta` | `{ text: string }` |
| `final` | `{ message: Message }` for the saved answer |
| `followups` | `{ messageId: string, followUps: string[] }` when suggestions are saved after the final message |
| `error` | `{ error: string, code: string, status: number }` |

A `: ping` comment can arrive during retrieval. A client disconnect cancels in-flight work. Once the final message has been sent, the next question can run while suggestions are generated.

```bash
curl -N -b cookies.txt -H 'Content-Type: application/json' \
  -d '{"question":"Summarize the Payments API runbook."}' \
  http://localhost:4000/api/chat/stream
```

#### Chat error codes

| Status | Code | Cause |
| --- | --- | --- |
| 400 | `invalid` | Invalid chat body. |
| 400 | `bad_selection` | At least one selected document is unavailable. |
| 409 | `busy_user` | The user already has an answer in progress. |
| 409 | `stale_sources` | Evidence or history changed before the answer could be saved. |
| 413 | `ai_too_long` | The provider could not accept the amount of context. |
| 429 | `ai_quota` | Provider usage limit reached. |
| 499 | `cancelled` | Internal cancellation status. A disconnected client receives no event. |
| 502 | `ai_failed` | Other failures handled by the chat route. |
| 503 | `missing_key` | Gemini key missing. |
| 503 | `ai_busy` | Provider busy or overloaded. |
| 504 | `ai_timeout` | Provider step timed out. |

### `GET /api/chat/history`

No body. Returns `200 { messages: Message[] }` with up to 100 of the user's most recent messages, ordered oldest to newest. User messages have an empty `sources` array. Errors are `401` and `500`.

```bash
curl -b cookies.txt http://localhost:4000/api/chat/history
```

### `DELETE /api/chat/history`

No body. Deletes the user's messages, records the clear time and clears their query cache. Returns `200 { ok: true }`. Errors are `401` and `500`.

```bash
curl -X DELETE -b cookies.txt http://localhost:4000/api/chat/history
```

## Settings

All routes in this section require the session cookie and follow the same CORS and `Origin` checks as other write routes. Saved API keys are encrypted at rest with AES-256-GCM and are never returned in API responses.

### `GET /api/settings/gemini`

No body. Returns `200 { hasKey, keyLast4, model, availableModels, serverKeyAvailable, source }`. `keyLast4` is the last 4 characters of the user's saved key or `null`. `source` is `"user"`, `"server"` or `"none"`. Errors are `401` and `500`.

```bash
curl -b cookies.txt http://localhost:4000/api/settings/gemini
```

### `PUT /api/settings/gemini`

Body is JSON with optional `apiKey` (10–512 characters, no whitespace) and/or `model` (must be one of `availableModels`). At least one field is required. Saving a key encrypts it for the signed-in user and requeues any of their documents that previously failed only because no key was configured.

Returns `200` with the updated settings shape from `GET /api/settings/gemini` (never the full key). Errors are `400`, `401` and `500`.

```bash
curl -X PUT -b cookies.txt -H 'Content-Type: application/json' \
  -d '{"apiKey":"YOUR_GEMINI_KEY","model":"gemini-3.5-flash-lite"}' \
  http://localhost:4000/api/settings/gemini
```

### `POST /api/settings/gemini/test`

Body is optional JSON `{ apiKey?: string }`. Makes a minimal model-list call to the Gemini v1 endpoint (sending the key in `x-goog-api-key`, never in the URL) using the key in the body if provided, otherwise the user's saved key, otherwise the server fallback key. Rate-limited per user (15 attempts per 5 minutes).

Returns `200 { ok: boolean, message: string }` with a plain-sentence status. Errors are `400` for an invalid body, `401`, `429` for rate limit, and `500`.

```bash
curl -X POST -b cookies.txt -H 'Content-Type: application/json' \
  -d '{}' http://localhost:4000/api/settings/gemini/test
```

### `DELETE /api/settings/gemini`

No body. Deletes the signed-in user's stored Gemini key and resets their settings to the server fallback (if any). Returns `200 { ok: true, hasKey, keyLast4, model, availableModels, serverKeyAvailable, source }`. Errors are `401` and `500`.

```bash
curl -X DELETE -b cookies.txt http://localhost:4000/api/settings/gemini
```

## Health

### `GET /api/health`

Public. No body. Returns `200 { ok: true, status, db: true, ai, reranker, missingKeys: string[] }` after a database probe. `status` is `setup_needed`, `starting`, `degraded` or `ready`. The `ai` object has boolean `embeddings` and `answers` flags and `answerProvider` (`gemini`, `anthropic`, `fake` or `null`). The `reranker` object has `enabled`, `state` (`off`, `loading`, `ready` or `failed`), `ready` and `error` (string or `null`). A probe failure returns `500`.

```bash
curl http://localhost:4000/api/health
```
