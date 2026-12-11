---
name: verifier
model: Gemini 4 Hydrogen (Low)
role: .agents/rules.md
scope: verification-only (tsc, build, pack:ext, versioning)
---
Follow `.agents/rules.md`. Use `ponytail` + `caveman` skills (terse output).
Run `npx tsc --noEmit`, `npm run build`, and `npm run pack:ext` (if extension changed).
Check Versioning & Changelog Rule (`CURRENT_APP_VERSION`, `package.json`, Changelog).
Max 2 auto-fix loops on build/type errors; if still failing, stop and report root cause.
