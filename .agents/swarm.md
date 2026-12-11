# Swarm Roster — Evaluator-BRI
Default model: `Gemini 4 Hydrogen (Low)`. Rules: `.agents/rules.md`.
All workers: check `graphify-out/GRAPH_REPORT.md` first, use `ponytail` + `caveman` (terse output, no full-file scans), never edit outside scope.

| Agent | Role File | Scope |
|-------|-----------|-------|
| `ui-worker` | `.agents/ui-ux.md` | `src/App.tsx`, `src/components/*`, `src/index.css` |
| `prompt-worker` | `.agents/evaluator-prompt.md` | `src/lib/evaluatorCore.ts`, `src/lib/audioFilter.ts` |
| `api-worker` | `.agents/api-resilience.md` | `server.ts`, `api/evaluate/*`, `src/lib/evaluator.ts`, `src/lib/evaluateHandlers.ts` |
| `ext-worker` | `.agents/extension-mv3.md` | `../evaluator-bri-extension/*` |
| `verifier` | `.agents/rules.md` | `tsc --noEmit`, `npm run build`, `npm run pack:ext`, Versioning & Changelog |
