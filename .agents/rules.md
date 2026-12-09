# Global Rules - Evaluator-BRI

- **Konteks & Hemat Token:** Selalu cek `graphify-out/GRAPH_REPORT.md` atau ringkasan Ponytail terlebih dahulu. Dilarang memindai seluruh repositori atau membaca file di luar daftar scope peran Anda.
- **Stack:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Express (`server.ts`), Vercel Edge/Serverless (`api/`), `@google/genai`.
- **Storage Web:** Panduan disimpan di IndexedDB `bri_roleplay_evaluator_db` (store `weekly_guides`, key `'current_week'`), fallback `localStorage` (`custom_gemini_key`, `weekId`, `guides`).
- **Batasan Eksekusi:** Maksimal 2x percobaan auto-fix jika `npm run build` atau `tsc --noEmit` gagal. Jika masih error, berhenti dan laporkan penyebabnya ke user.
- **Regresi Nol:** Jangan merusak alur `upload-init`, `upload-chunk`, `file-status`, antrea
