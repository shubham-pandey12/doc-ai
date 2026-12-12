# Evaluation

Use `npm test` for repeatable checks with simulated AI providers. Use the eval scripts to measure retrieval or answers with the configured providers and bundled samples.

## End-to-end evaluation

`npm run eval` runs [eval/run.mts](../eval/run.mts) against a running backend. Start the app with `npm start`, leave it running, then run the evaluation in a second terminal.

The script signs up two test accounts on that backend, uploads the sample files and waits for indexing. It checks expected answer text and cited filenames, then tests replacement, cross-user isolation and deletion. It reports counts by case type and returns a nonzero exit code if a check fails. Use a dedicated local instance if you want to keep its test accounts, documents and chat history away from your own.

| Option | Default | Purpose |
| --- | --- | --- |
| `EVAL_API_URL` | `http://localhost:4000` | Target backend. |
| `EVAL_TYPES` | All case types | Comma-separated filter for question cases. Lifecycle checks still run. |
| `EVAL_DELAY_MS` | `13000` | Delay between a user's chat requests to pace provider usage. |

## Retrieval evaluation

`npm run eval:retrieval` runs [eval/retrieval.mts](../eval/retrieval.mts) against its own temporary database. It needs the backend configuration and a Gemini key. It indexes the samples using the ingestion code and calls retrieval and document-read functions directly, without a running app or a chat model. It uses the configured reranker and defaults to the shared model cache and a sample embedding cache under `data/`.

[eval/questions.json](../eval/questions.json) lists the sample files and cases shared by both evals. Cases can specify a type, a question, preceding turns, expected substrings and an expected source filename. The retrieval eval uses only cases with an expected file and facts and no preceding turns. It reports recall when all expected facts are present in the expected file's results. Mean reciprocal rank (MRR) uses the position of the first expected fact. It also prints p50 and p95 latency and any misses. Set `EVAL_VERBOSE=1` in the process environment for per-question output.

### Recorded retrieval baseline

The script selects a mode from [eval/retrieval-baseline.json](../eval/retrieval-baseline.json) and returns a nonzero exit code if either measured metric falls below the stored baseline.

| Mode | Setting | Recall | MRR |
| --- | --- | ---: | ---: |
| Default | Positive `WHOLE_CONTEXT_MAX_CHARS` | 1 | 0.44765017117958295 |
| Ranked search | `WHOLE_CONTEXT_MAX_CHARS=0` | 0.9803921568627451 | 0.9248366013071896 |

In default mode, small scopes are passed to the model whole rather than ranked. Documents with keyword matches for the question come first and passages keep reading order inside each document, so MRR is lower than in ranked search by design. Ranked search is the mode where MRR measures retrieval quality. The baseline file contains recall and MRR only. The latency percentiles come from the current run. Explicit whole-document cases use the document-read path in both modes.

## Automated tests

Run `npm test` from the root or `npm --workspace=backend test`. The backend runs the Node test runner through `tsx` with one test file at a time. The test setup uses temporary SQLite databases and upload directories. Tests use deterministic AI fakes or local HTTP provider stubs. The real reranker can need a first-time download if its model cache is empty.

| File | Coverage |
| --- | --- |
| [api.test.ts](../backend/test/api.test.ts) and [api/](../backend/test/api/) | Entry point for the API suites (auth, documents, chat, provider summaries and failures): Authentication, upload, indexing, citations, streaming, cancellation, replacement, deletion, history and provider failures. |
| [api-search.test.ts](../backend/test/api-search.test.ts) | Runs the same API suite with whole-scope search disabled to exercise ranked retrieval. |
| [history-context.test.ts](../backend/test/history-context.test.ts) | History filtering, cache isolation, cancellation and public error messages. |
| [scoped-search.test.ts](../backend/test/scoped-search.test.ts) | Retrieval ranking and aggregation within selected documents. |
| [unit.test.ts](../backend/test/unit.test.ts) | Keyword queries, PDF layout and chunking, ranking helpers, provider limits, tool protocol and follow-up parsing. |
| [setup.ts](../backend/test/setup.ts) and [fixtures/](../backend/test/fixtures/) | Test environment setup, sample PDFs and fixture metadata. |
