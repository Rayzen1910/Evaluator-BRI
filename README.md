# Evaluator Roleplay BRI

Aplikasi web dan ekstensi Chrome untuk mengevaluasi video roleplay layanan nasabah BRI (**Satpam/GM**, **Teller**, **Customer Service**, dan **Universal Banker**) secara otomatis menggunakan Gemini AI.

🌐 **Live App:** [evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)

## Fitur Utama

- **Panduan Mingguan Lokal:** Unggah skrip roleplay mingguan (`.xlsx`, `.xls`, `.pdf`, `.docx`) yang tersimpan otomatis di browser (`IndexedDB`) dengan periode aktif Senin–Minggu.
- **Evaluasi Multi-Video & Rekam Layar:** Analisis hingga 5 video sekaligus atau rekam langsung dari tab/layar browser menggunakan **Ekstensi Chrome (One-Click Recorder & Floating Overlay)**.
- **Evidence-First AI Cross-Check:** Pemeriksaan silang nominal transaksi, penyebutan nama sesuai skrip, gestur & postur, alur layanan, serta hitungan SLA (durasi inti vs total durasi).
- **Output Siap Kirim:** Menghasilkan ringkasan siap salin ke WhatsApp, daftar temuan ketidaksesuaian dengan timestamp `[MM:SS]`, dan transkrip lengkap per pembicara.
- **Multi-Model & BYOK:** Mendukung mode **Auto**, **Gemini 4 Hydrogen**, **Gemini 4 Hydrogen (Cepat)**, **Gemini 3.8 Flash**, dan **Gemini 3.6 Flash** menggunakan **Gemini API Key pribadi (BYOK)** di browser.
- **Fokus Suara Peserta:** Filter audio (*Web Audio API*) untuk memperjelas vokal dan meredam kebisingan latar.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4
- **Backend / API:** Express (`server.ts`) & Vercel Functions (`api/evaluate/*`)
- **AI & Parser:** `@google/genai`, `xlsx`, `pdfjs-dist`, `mammoth`

## Menjalankan Secara Lokal

```bash
npm install
npm run dev
