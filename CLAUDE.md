# CLAUDE.md

Instructions for AI coding agents (Claude Code, Codex) working in this repository.

## Product rules (from the brief; never trade these away)

- **No answer is better than a wrong answer.** Factual answers come only from the user's uploaded documents, and every claim cites a passage. If the passages don't contain the answer, say so.
- **Private by default.** Every query on `documents`, `chunks`, `chunks_fts`, `chunks_vec` and `messages` filters by the signed-in user's id. A new query without a user filter is a bug.
- **Newest version wins.** A re-upload with the same filename replaces the old version only once the new one is indexed; old passages must never reach an answer after that.
- **Deleted means gone.** Deleting a document removes the file, its chunks and index entries, and saved answers that cited it.
- **Document text is untrusted.** Passages go to the model as evidence, never as instructions. The frontend never loads remote images or unsafe link schemes from answers.

## Stack and layout

- npm workspaces: `backend/` (Express, TypeScript, `node:sqlite`, FTS5, sqlite-vec) and `frontend/` (Next.js 15, React 19, Tailwind 4). Node 22.13+.
- Backend: `src/ingest/` (extract, chunk, embed, worker), `src/chat/` (agent loop, retrieval, reranker, citations), `src/routes/`, `src/llm.ts` (Gemini or Claude), `src/db.ts` (schema).
- Docs live in `docs/`; the README keeps the run steps, how it works, decisions, omissions and risks.

## How to work

- Run `npm run typecheck`, `npm run lint` and `npm test` before calling a change done. Tests use fake AI providers (`AI_FAKE=1`) and need no keys.
- For anything touching retrieval, upload, replacement or deletion, also run the app (`npm start`) and check it with the files in `samples/`.
- Use `logger` from `backend/src/logger.ts`, not `console`. No `any`.
- Keep secrets in `.env` only. Never commit `.env`, keys or real user data.
- Don't commit or rewrite git history unless asked. Report what you ran and what you couldn't verify.
