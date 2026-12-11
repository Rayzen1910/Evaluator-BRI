# PRD - Evaluator BRI (Ralph Loop)

## Context & References
- **Rules:** `@.agents/rules.md`
- **Knowledge Graph:** `graphify-out/GRAPH_REPORT.md` (check before scanning files)
- **Stack:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Express (`server.ts`), Vercel (`api/`), `@google/genai`
- **Storage:** IndexedDB `bri_roleplay_evaluator_db` (`weekly_guides`, key `'current_week'`), `localStorage` fallback (`custom_gemini_key`, `weekId`, `guides`)

## Guardrails
- **Scope:** Only read/edit files explicitly listed in the active task.
- **No Regression:** Preserve `upload-init`, `upload-chunk`, `file-status`, queue, and evaluation flows.
- **Build Gate:** Run `tsc --noEmit` and `npm run build` (max 2 auto-fix attempts).
- **Versioning:** Bump `CURRENT_APP_VERSION`, `package.json`, and top of Changelog on release.

## Scoped Tasks
- [ ] Define task 1 (target files, acceptance criteria, verification command)
