# AI Usage Documentation (`AI_USAGE.md`)

This document records the actual AI tools, prompts, verification workflows, and genuine AI mistakes caught and corrected during the ViralLens Docs UI/UX redesign.

---

## 1. AI Tools & Integrations Used

1. **Google Antigravity (AI Coding & Design Agent):** Repository analysis, UI/UX audit, Stitch orchestration, React/Next.js/Tailwind implementation, browser verification, and functional regression testing.
2. **Google Stitch MCP (`https://stitch.googleapis.com/mcp`, model `GEMINI_3_8_FLASH`):**
   - Project ID: `projects/10326272347858608033` (*ViralLens Docs — UI/UX Redesign Concepts*)
   - Generated 3 initial visual design concepts for the main workspace:
     - Concept A (Minimal Professional): `screens/eb15083b9f254195b30940cc12270439`
     - Concept B (Premium AI Workspace — Selected): `screens/b56c17a58463479c8570136a982b1666`
     - Concept C (Enterprise Document Intelligence): `screens/0e26f50499234c63aabb6610177e0519`
   - Generated remaining Concept B screens:
     - Document Library: `screens/877a6598ffdf419dbad15419cb03342c`
     - Authentication: `screens/271e3736c1084447a928ee6c45f9f565`
     - Landing Page: `screens/71752bd8a7c14d599589523b0b8367d5`
   - Credentials were kept outside the repository in `~/.gemini/config/mcp_config.json`.
3. **Official Google Stitch Skills (`google-labs-code/stitch-skills`):** Installed `stitch-design`, `stitch-build`, and `stitch-utilities` globally to follow structured prompt enhancement and design-system workflows.
4. **Browser Automation (Chrome DevTools subagent):** Used before implementation to audit the original UI (Desktop `1440×900`, Mobile `390×844`) and after implementation to verify visual parity, interactive controls, accessibility, and zero horizontal overflow (`1440px`, `390px`, `360px`).

---

## 2. Primary Prompt Recorded

The redesign was driven by the user's comprehensive ViralLens UI/UX Redesign brief:
- Role: Senior product designer, UI/UX architect, creative director, and senior frontend engineer.
- Constraints: Preserve Next.js + TypeScript + Tailwind CSS + Express + SQLite/sqlite-vec/FTS5 stack, preserve authentication, RAG pipeline, grounding guard, user isolation, versioning, and deletion; no mock data in production; no fabricated citations or confidence scores; no unbacked features.
- Workflow: Audit existing UI (`UI_AUDIT.md`) → Configure Google Stitch MCP → Research NotebookLM/Claude/Perplexity/Linear/Notion → Generate 3 visual concepts in Stitch → Get user approval → Create `DESIGN.md` → Implement incrementally → Visually verify in browser → Run functional regression tests → Document everything with clean Git commits.

---

## 3. Genuine AI Mistakes Discovered & How They Were Corrected

### Mistake 1 — Stitch Generated Unsupported UI Elements (Scope Drift)
- **What happened:** When Google Stitch generated the Concept B and Concept C high-fidelity screens, it hallucinated several standard SaaS UI elements that are **not supported by the Express backend**:
  - `"History"` and `"Settings"` navigation items in the Concept B sidebar.
  - A `"Forgot password?"` link on the Concept B Sign-In screen.
  - A `"Confidence: High"` badge on Concept C's answer card and `"Hybrid score: 0.94"` on the Landing Page preview.
- **How it was discovered:** By visually inspecting every downloaded Stitch PNG screenshot against our backend API contract table in `UI_AUDIT.md` (`POST /api/auth/*`, `/api/documents/*`, `/api/chat/*`).
- **How it was corrected:** Every unsupported element was explicitly stripped during React implementation (`WorkspaceShell.tsx`, `AuthForm.tsx`, `page.tsx`) so that 100% of visible navigation links, actions, and badges correspond to real backend functionality.

### Mistake 2 — Windows PowerShell `Invoke-WebRequest` Hung on Stitch MCP Endpoint
- **What happened:** During Stitch MCP verification, an initial PowerShell 5.1 `Invoke-WebRequest` call to `https://stitch.googleapis.com/mcp` stalled until timeout.
- **How it was discovered:** Checking background task status showed the config file had been written cleanly, but the HTTP call had not returned after 18 seconds.
- **How it was corrected:** Cancelled the stalled PowerShell task and verified the Streamable HTTP endpoint using Node.js native `fetch` (Node 26), which returned `HTTP 200` and the full MCP tool list in under 1 second.

### Mistake 3 — Duplicate Dev Server Process Triggered `EADDRINUSE`
- **What happened:** Launching `npm run dev` while ports `3000`/`4000` were still transitioning caused `EADDRINUSE` errors in `node --watch` on the backend.
- **How it was discovered:** Browser verification initially hit `net::ERR_CONNECTION_REFUSED`, and checking `Get-NetTCPConnection` + task logs exposed the port contention.
- **How it was corrected:** Cleaned up duplicate background tasks, started a single clean dev server for live browser verification, and ran the functional regression suite against a cleanly spawned, self-terminating backend instance.

---

## 4. Verification Summary

- **Production Build:** `npm run build` passed cleanly (backend `tsc` + frontend `next build`, 0 TypeScript or ESLint errors).
- **Browser Visual Verification:** Inspected `/`, `/login`, `/chat`, and `/documents` at `1440×900`, `390×844`, and `360×800`; verified computed Concept B CSS tokens, `Newsreader` + `Inter` typography, password visibility toggle, accessible `ConfirmModal` (`Escape` key), right-hand Source Inspector tabs, mobile slide-over drawer, zero app console errors, and zero horizontal overflow.
- **Functional Regression Tests:** Executed automated end-to-end API checks covering signup, login, logout, 401 unauthorized rejection, document upload & embedding/indexing, identical re-upload (`unchanged: true`), atomic replacement (`replaced: true`), cross-user isolation (`404` on cross-user delete, 0 visible docs), grounded Q&A, refusal on unanswerable queries, and permanent deletion.

---

## 5. When the AI was wrong: the number check that let wrong totals through

**Context.** The grounding guard drops any sentence whose numbers are not in its cited passage. That also dropped correct computed answers ("That is 4 companies", "a total of $1,450"), so Claude Code (the coding agent used for the RAG work) was asked to allow derived numbers.

**What the AI did.** Its first version accepted a number if it could be *some* sum, count or difference of figures anywhere nearby. The tests it wrote all passed, because they only checked that correct derived answers were now accepted.

**How it was caught.** We asked a second model (Codex) to review the change adversarially, then had independent agents reproduce every finding. The loose rule accepted wrong answers:
- "Johnson and Johnson" counted as 2 items;
- a $70 total accepted for a $40 meal plus unrelated figures;
- partial sums of a list accepted as "the total";
- a year gap ("4 years") accepted where the question was about awards;
- counts taken across two different lists.

For a product whose first rule is "a wrong answer is worse than no answer", this was a regression disguised as an improvement.

**The fix.** Derivations became exact and position-based:
- a total must equal the sum of *all* figures in the adjacent list (or earlier in the same paragraph);
- a count is allowed only when the question asks for a count, and must equal the number of cited items in the adjacent list;
- a duration must equal a date range in the cited passage;
- a difference must be between the two figures in the same sentence.

Each wrong-answer case from the review is now a regression test that must stay rejected (`backend/test/unit.test.ts`, "derived answers").

**Lesson.** Tests written by the same agent that wrote the code tend to confirm its intent. For safety rules, write the *must-reject* cases first, and get a review from a model that did not write the change.

A second, smaller example from the same work: the AI's first schema migration renamed the `documents` table before rebuilding it. SQLite then silently repointed the `chunks` foreign key at the renamed copy, which was dropped, so deleting a document stopped deleting its chunks. The existing tests started from fresh databases and missed it. An independent review caught it. The fix uses the safe rebuild order, adds a startup repair and an index-consistency sweep, and adds tests that migrate real old-format databases.
