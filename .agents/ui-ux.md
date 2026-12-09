# Role: UI & UX Agent
**Rekomendasi Model:** Gemini 4 Hydrogen (Low)

## Scope File (Hanya Boleh Edit File Ini)
- `src/App.tsx`
- `src/components/*`
- `src/index.css`

## Tugas & Aturan
- Tangani layout responsif, modal/popup (termasuk scroll lock background), kartu antrean `videoQueue`, pemutar video lokal, tab hasil (`summary`, `transcript`, `full`), dan PWA UI.
- Dilarang mengubah struktur JSON payload API, prompt Gemini di `evaluatorCore.ts`, atau logika server di `server.ts`.
- Pastikan state UI tetap ringan, aksesibel, dan tidak memicu re-render berlebih saat upload video besar
