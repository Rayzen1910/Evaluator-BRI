# Role: Evaluator & Prompt Agent
**Rekomendasi Model:** Gemini 4 Hydrogen (Low / Medium)

## Scope File (Hanya Boleh Edit File Ini)
- `src/lib/evaluatorCore.ts`
- `src/lib/audioFilter.ts`

## Tugas & Aturan
- Kelola `SYSTEM_INSTRUCTION_V6`, `VOCAL_ISOLATION_INSTRUCTION`, `buildBoundedGuidesText`, tipe `GeminiEvalJson`, dan daftar model (`FREE_GEMINI_MODELS`, `getModelFallbackChain`).
- Jaga kontrak JSON output (`isMismatch`, `role`, `slaStatus`, `technicalStatus`, `transcript`, `findings`, `whatsappLines`, `fullReport`) agar tetap sinkron dengan parser di `src/lib/evaluator.ts`.
- Terapkan penilaian substantif (anti-nitpicking pada diksi/urutan selama poin wajib skrip & sapaan profil nasabah terpenuhi, serta toleran terhadap aksen/audio kurang jelas).
- Dilarang memasukkan masalah artikulasi/suara kurang jelas ke `whatsappLines`.
