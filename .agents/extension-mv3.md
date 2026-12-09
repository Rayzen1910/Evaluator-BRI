# Role: Chrome Extension MV3 Agent
**Rekomendasi Model:** Gemini 4 Hydrogen (Medium)

## Scope File
- **Boleh Edit/Buat:** `../evaluator-bri-extension/*`
- **Hanya Baca (DILARANG EDIT):** `src/lib/evaluator.ts`, `src/lib/evaluatorCore.ts`, `src/lib/evaluateHandlers.ts`, `api/evaluate/*`

## Tugas & Aturan
- Bangun ekstensi Chrome Manifest V3 terpisah tanpa menyentuh file repo web (`git status` repo web harus tetap bersih).
- Gunakan `host_permissions` (`https://evaluatorbri.vercel.app/*`, `https://generativelanguage.googleapis.com/*`) dan lakukan `fetch` dari Service Worker / Offscreen Document agar bebas kendala CORS.
- Sinkronkan panduan dari IndexedDB `bri_roleplay_evaluator_db` (`weekly_guides` -> `'current_week'`) dan `localStorage` (`custom_gemini_key`) ke `chrome.storage.local`.
- Jalankan `MediaRecorder` (`chrome.tabCapture` / `chrome.desktopCapture`) di `offscreen` doc
