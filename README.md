<div align="center">

<img src="./design/banner.jpeg" alt="Evaluator Roleplay BRI Banner" width="100%" />

<h1>Evaluator Roleplay BRI</h1>

<p><strong>Audit otomatis video roleplay layanan nasabah BRI berbasis Gemini AI — lengkap dengan cek nominal, nama skrip, gestur, SLA, transkrip <code>[MM:SS]</code>, dan ringkasan siap kirim WhatsApp.</strong></p>

<p>
  <a href="[https://evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)"><img src="[https://img.shields.io/badge/Live_App-evaluatorbri.vercel.app-00529C?style=for-the-badge&logo=vercel&logoColor=white](https://img.shields.io/badge/Live_App-evaluatorbri.vercel.app-00529C?style=for-the-badge&logo=vercel&logoColor=white)" alt="Live App" /></a>
  <a href="[https://github.com/Rayzen1910/Evaluator-BRI/releases](https://github.com/Rayzen1910/Evaluator-BRI/releases)"><img src="[https://img.shields.io/badge/Version-v1.4.2-0f766e?style=for-the-badge](https://img.shields.io/badge/Version-v1.4.2-0f766e?style=for-the-badge)" alt="Version" /></a>
  <a href="#-ekstensi-chrome-one-click-recorder"><img src="[https://img.shields.io/badge/Chrome_Extension-MV3-f59e0b?style=for-the-badge&logo=googlechrome&logoColor=white](https://img.shields.io/badge/Chrome_Extension-MV3-f59e0b?style=for-the-badge&logo=googlechrome&logoColor=white)" alt="Chrome Extension" /></a>
</p>

<p>
  <a href="[https://evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)">Buka Aplikasi</a> ·
  <a href="#-cara-pakai">Panduan Penggunaan</a> ·
  <a href="#-arsitektur--alur-evaluasi">Arsitektur</a> ·
  <a href="[https://github.com/Rayzen1910/Evaluator-BRI/issues](https://github.com/Rayzen1910/Evaluator-BRI/issues)">Laporkan Bug</a>
</p>

</div>

---

> [!IMPORTANT]
> **BYOK (Bring Your Own Key):** Aplikasi ini berjalan dengan **Gemini API Key pribadi** yang dimasukkan langsung melalui menu **Settings** di browser (`localStorage`), sehingga kuota dan privasi tetap terpisah per pengguna.

## ✨ Fitur Utama

| Modul | Kemampuan | Detail |
| :--- | :--- | :--- |
| **Panduan Mingguan Lokal** | Multi-format skrip (`.xlsx`, `.xls`, `.pdf`, `.docx`) | Tersimpan otomatis di `IndexedDB` dengan reset mingguan (Senin–Minggu) |
| **Evidence-First AI Audit** | Satpam/GM, Teller, CS, dan Universal Banker | Cek silang nominal rupiah, nama sesuai skrip, gestur/postur, & hitungan SLA |
| **Multi-Video & Filter Audio** | Batch hingga 5 video + *Web Audio API* | Meredam kebisingan latar agar suara peserta lebih jelas |
| **Ekstensi Chrome (MV3)** | *One-Click Recorder* & *Floating Overlay* | Rekam langsung tab dashboard QA tanpa unduh video manual |
| **Output Siap Kirim** | Ringkasan WA, Temuan, & Transkrip `[MM:SS]` | Satu klik salin ke WhatsApp + timestamp video yang bisa diklik |

## 🔄 Arsitektur & Alur Evaluasi

```mermaid
flowchart LR
    A[Upload Skrip Mingguan<br/>Excel / PDF / DOCX] --> B[(IndexedDB<br/>weekly_guides)]
    C[Video Roleplay<br/>Upload / Rekam Ekstensi] --> D[Audio Vocal Filter<br/>Web Audio API]
    B --> E[Evaluator Core<br/>Evidence-First Cross-Check]
    D --> E
    E --> F{Model AI<br/>BYOK / Auto Fallback}
    F --> G[Ringkasan WA + Temuan<br/>& Transkrip MM:SS]
```

## 🛠️ Tech Stack

<p>
  <img src="[https://img.shields.io/badge/React_19-20232A?style=for-the-badge&logo=react&logoColor=61DAFB](https://img.shields.io/badge/React_19-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)" alt="React 19" />
  <img src="[https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white](https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white)" alt="TypeScript" />
  <img src="[https://img.shields.io/badge/Vite_8-646CFF?style=for-the-badge&logo=vite&logoColor=white](https://img.shields.io/badge/Vite_8-646CFF?style=for-the-badge&logo=vite&logoColor=white)" alt="Vite 8" />
  <img src="[https://img.shields.io/badge/Tailwind_CSS_v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white](https://img.shields.io/badge/Tailwind_CSS_v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)" alt="Tailwind CSS" />
  <img src="[https://www.google.com/search?q=https://img.shields.io/badge/Google_Gemini_AI-4285F4%3Fstyle%3Dfor-the-badge%26logo%3Dgooglegemini%26logoColor%3Dwhite](https://www.google.com/search?q=https://img.shields.io/badge/Google_Gemini_AI-4285F4%3Fstyle%3Dfor-the-badge%26logo%3Dgooglegemini%26logoColor%3Dwhite)" alt="Gemini AI" />
  <img src="[https://img.shields.io/badge/Vercel-000000?style=for-the-badge&amp;logo=vercel&amp;logoColor=white](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&amp;logo=vercel&amp;logoColor=white)" alt="Vercel" />
</p>

## 🚀 Cara Pakai

1. Buka **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** dan masuk ke tab **Settings** untuk memasukkan **Gemini API Key** pribadi.
2. Unggah file skrip/panduan roleplay minggu ini (`.xlsx`, `.xls`, `.pdf`, atau `.docx`).
3. Pilih model AI (**Auto**, **Gemini 4 Hydrogen**, **Gemini 4 Hydrogen Cepat**, **Gemini 3.8 Flash**, atau **Gemini 3.6 Flash**).
4. Unggah 1–5 video (atau gunakan **Ekstensi Chrome** untuk rekam langsung), lalu klik **Mulai Evaluasi Video**.

<details id="-ekstensi-chrome-one-click-recorder">
<summary><b>🧩 Ekstensi Chrome (One-Click Recorder)</b></summary>

1. Unduh paket ekstensi langsung dari banner di **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** lalu ekstrak ke satu folder.
2. Buka `chrome://extensions` di browser Chrome/Edge, aktifkan **Developer mode**.
3. Klik **Load unpacked** dan pilih folder hasil ekstrak.
4. Buka halaman web Evaluator BRI sekali agar panduan & API Key tersinkron otomatis ke ekstensi.

</details>

<details>
<summary><b>💻 Menjalankan Secara Lokal (Development)</b></summary>

```bash
git clone https://github.com/Rayzen1910/Evaluator-BRI.git
cd Evaluator-BRI
npm install
npm run dev
```

> [!TIP]
> Tidak perlu konfigurasi `.env` untuk pemakaian normal—cukup masukkan Gemini API Key di menu **Settings** aplikasi.

</details>
