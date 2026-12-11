<div align="center">

<img src="./design/banner.jpeg" alt="Evaluator Roleplay BRI Banner" width="100%" />

# Evaluator Roleplay BRI

**Audit otomatis video roleplay layanan nasabah BRI berbasis Gemini AI — lengkap dengan cek nominal, nama skrip, gestur, SLA, transkrip `[MM:SS]`, dan ringkasan siap kirim WhatsApp.**

[[https://img.shields.io/badge/Live_App-evaluatorbri.vercel.app-00529C?style=for-the-badge&logo=vercel&logoColor=white]](https://evaluatorbri.vercel.app)
[[https://img.shields.io/badge/Version-v1.4.2-0f766e?style=for-the-badge]](https://github.com/Rayzen1910/Evaluator-BRI/releases)
[[https://img.shields.io/badge/Chrome_Extension-MV3-f59e0b?style=for-the-badge&logo=googlechrome&logoColor=white]](#-ekstensi-chrome-one-click-recorder)

[Buka Aplikasi](https://evaluatorbri.vercel.app) · [Panduan Penggunaan](#-cara-pakai) · [Arsitektur](#-arsitektur--alur-evaluasi) · [Laporkan Bug](https://github.com/Rayzen1910/Evaluator-BRI/issues)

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
