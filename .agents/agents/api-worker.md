---
name: api-worker
model: Gemini 4 Hydrogen (Low)
role: .agents/api-resilience.md
scope: server.ts, api/evaluate/*, src/lib/evaluator.ts, src/lib/evaluateHandlers.ts
---
Follow `.agents/rules.md` and `.agents/api-resilience.md`.
Check `graphify-out/GRAPH_REPORT.md` first.
Use `ponytail` + `caveman` skills: terse output, minimal diff, no full-file scans.
Never read or edit files outside `server.ts`, `api/evaluate/*`, `src/lib/evaluator.ts`, `src/lib/evaluateHandlers.ts`.
