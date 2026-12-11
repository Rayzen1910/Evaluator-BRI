---
name: prompt-worker
model: Gemini 4 Hydrogen (Low)
role: .agents/evaluator-prompt.md
scope: src/lib/evaluatorCore.ts, src/lib/audioFilter.ts
---
Follow `.agents/rules.md` and `.agents/evaluator-prompt.md`.
Check `graphify-out/GRAPH_REPORT.md` first.
Use `ponytail` + `caveman` skills: terse output, minimal diff, no full-file scans.
Never read or edit files outside `src/lib/evaluatorCore.ts`, `src/lib/audioFilter.ts`.
