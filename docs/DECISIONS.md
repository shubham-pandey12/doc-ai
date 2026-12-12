# Decisions

## Decisions and trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Keep document rows and both indexes in SQLite | Index updates, replacement and deletion can share a transaction. Reviewers need no database service. | Storage and query capacity are tied to one machine. |
| Give small scopes to the model in full | The model can use details spread across sections. | More evidence goes into a provider request. |
| Let the model choose when to use a tool | It can interpret follow-ups and try multiple searches or reads. | Each tool round can add a model call and latency. |
| Run the reranker locally | Reranking uses no provider token budget and keeps its input on the backend machine. | The model needs a download and uses CPU time. |
| Use Gemini embeddings and a configurable answer provider | The default needs one key. An Anthropic key allows Claude to generate answers. | Indexing depends on Gemini availability even when Claude supplies the answers. |

## What we didn't build, and why

- **OCR and broader file support.** The project focuses on text PDFs, TXT and Markdown. OCR would add a dependency and introduce recognition errors. DOCX and other formats would need separate extractors.
- **Full table reconstruction or bounded-memory PDF extraction.** The extractor targets readable page layouts and common tables. It holds extracted text in memory under the upload cap. Merged cells, wrapped rows and shifting columns can lose structure.
- **Sharing, multiple chats and version history.** A private library, one history per user and a live document with an optional pending replacement cover the core workflow.
- **Server-side session revocation.** Signed cookies avoid server-side session storage. Clearing a cookie on logout leaves a copied token valid until its seven-day expiry.
- **Hosted deployment, CI and a separate queue service.** The assignment targets a local run. Hosting adds cost, and SQLite provides the queue used by the in-process worker.

## Biggest risks

1. **Incorrect answers and retrieval misses.** The model can misread a passage, skip a useful search or miss a fact in a large scope. Citations let readers check the evidence. The server counts numeric claims it cannot match to cited passages.
2. **Untrusted document text.** The prompt marks passages as untrusted evidence and the renderer blocks remote images and unsafe link schemes. A document may still influence answer wording.
3. **Provider exposure and quota.** Gemini receives chunk text for embeddings. The configured answer provider receives evidence for generation. Local deletion cannot remove provider-side copies. Quotas can delay indexing or interrupt chat.
4. **Local data loss.** The database, uploads and chat history live on one machine. The repository provides no backup workflow.
