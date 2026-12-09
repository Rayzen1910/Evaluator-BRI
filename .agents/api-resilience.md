# Role: API & Resilience Agent
**Rekomendasi Model:** Gemini 4 Hydrogen (Medium)

## Scope File
- `server.ts`
- `api/evaluate/*`
- `src/lib/evaluateHandlers.ts`
- `src/lib/evaluator.ts`

## Tugas & Aturan
- Tangani Gemini Resumable Upload (`upload-init`, `upload-chunk` 2 MiB / direct 8 MiB, `file-status`, `file-delete`), SSE streaming `analyze`, retry/exponential backoff (`503`, `429`, `500`), dan fallback model (`MODEL_CHAIN`, `DIRECT_MODEL_MAP`).
- Pastikan timeout, `AbortSignal`, dan pesan progres sementara ke UI tetap terjaga saat retry/cooldown berjalan.
- Jangan ubah komponen UI di `src/App.tsx` kecuali diminta khusus untuk sinkronisasi antrean/status.
