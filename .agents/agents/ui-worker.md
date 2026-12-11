---
name: ui-worker
model: Gemini 4 Hydrogen (Low)
role: .agents/ui-ux.md
scope: src/App.tsx, src/components/*, src/index.css
---
Follow `.agents/rules.md` and `.agents/ui-ux.md`.
Check `graphify-out/GRAPH_REPORT.md` first.
Use `ponytail` + `caveman` skills: terse output, minimal diff, no full-file scans.
Never read or edit files outside `src/App.tsx`, `src/components/*`, `src/index.css`.
