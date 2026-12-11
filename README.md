<div align="center">

<img src="./design/banner.jpeg" alt="Evaluator Roleplay BRI Banner" width="100%" />

<h1>Evaluator Roleplay BRI</h1>

<p><strong>Platform audit otomatis video roleplay layanan nasabah BRI berbasis Gemini AI — dilengkapi <em>Evidence-First Cross-Check</em>, filter vokal <em>Web Audio API</em>, antrean multi-video, serta Ekstensi Chrome MV3 untuk rekam &amp; analisis langsung dari tab dashboard QA.</strong></p>

<p>
  <a href="https://evaluatorbri.vercel.app"><kbd> 🌐 &nbsp;Live App: evaluatorbri.vercel.app </kbd></a> &nbsp;
  <kbd> 🏷️ &nbsp;v1.4.2 </kbd> &nbsp;
  <a href="#-ekstensi-chrome-one-click-recorder"><kbd> 🧩 &nbsp;Chrome Extension MV3 </kbd></a> &nbsp;
  <a href="https://github.com/Rayzen1910/Evaluator-BRI/issues"><kbd> 🐛 &nbsp;Laporkan Bug </kbd></a>
</p>

<p>
  <a href="#-peran-yang-diaudit">Peran Audit</a> &nbsp;·&nbsp;
  <a href="#-evidence-first-ai-engine">Mesin AI</a> &nbsp;·&nbsp;
  <a href="#-arsitektur--alur-data">Arsitektur</a> &nbsp;·&nbsp;
  <a href="#-model-ai--ketahanan-api">Model &amp; Resilience</a> &nbsp;·&nbsp;
  <a href="#-struktur-proyek">Struktur Proyek</a> &nbsp;·&nbsp;
  <a href="#-cara-pakai--pengembangan">Cara Pakai</a>
</p>

</div>

---

> [!IMPORTANT]
> **BYOK (Bring Your Own Key):** Aplikasi ini mengutamakan **Gemini API Key pribadi** yang disimpan lokal di browser (`localStorage`), sehingga proses unggah dan evaluasi berjalan mandiri per pengguna tanpa berbagi kuota antar unit/auditor.

## 🎯 Peran yang Diaudit

Aplikasi membaca file panduan/skrip mingguan (`.xlsx`, `.xls`, `.pdf`, `.docx`) yang diunggah auditor, lalu menyesuaikan kriteria evaluasi dengan peran pada video:

| Peran Layanan | Fokus Audit Utama | Aturan Khusus & SLA |
| :--- | :--- | :--- |
| **Satpam / GM** | Salam pembuka, gestur namaste, penggalian kebutuhan, penyerahan nomor antrean, & *closing* | Penilaian berbasis substansi; info antrean/KTP fleksibel sepanjang alur |
| **Teller** | Panggil antrean berdiri, verifikasi KTP & formulir WIC, **cek silang nominal & pecahan**, validasi, & edukasi | **Batas SLA 02:00** (dihitung dari durasi inti transaksi di luar segmen edukasi; tampilkan inti + total durasi) |
| **Customer Service** | Penggalian kebutuhan mendalam, penjelasan produk/biaya/risiko, verifikasi dokumen, & solusi | Sapaan dinamis (`Bapak`/`Ibu`/`Mas`/`Mbak`) menyesuaikan visual & konteks |
| **Universal Banker** | Kombinasi layanan transaksi & konsultasi produk dalam satu alur terpadu | Verifikasi kelengkapan alur pokok tanpa menuntut hafalan skrip kata-per-kata |

## 🧠 Evidence-First AI Engine

Inti kecerdasan evaluasi berada di `src/lib/evaluatorCore.ts` (`SYSTEM_INSTRUCTION_V6`). Sebelum menghasilkan `findings` dan `whatsappLines`, AI wajib melewati tahap **2B. Evidence-First Cross-Check**:

1. **Verifikasi Nominal & Digit Transaksi:** Membandingkan setiap nominal rupiah, pecahan uang, dan digit rekening antara ucapan nasabah, *readback* petugas, serta teks skrip/judul video. Selisih sekecil apa pun (mis. `16.300.000` vs `16.350.000`) wajib dicatat dan melarang status *"Tidak ada revisi, sudah sesuai semua kriteria."*
2. **Penyebutan Nama Pegawai & Nasabah:** Mengecek apakah skrip/panduan mewajibkan perkenalan nama petugas atau penyebutan nama nasabah, lalu memastikan baris pertama ringkasan WhatsApp selalu memuat `Nama Peserta / Cabang / Unit Kerja`.
3. **Anti-Halusinasi Postur (Berdiri vs Duduk):** AI dilarang menuduh petugas *"duduk"* jika pinggang ke bawah atau kursi tertutup meja *counter* tanpa bukti visual yang nyata.
4. **Acuan Timer Pemutar Video:** Untuk video hasil rekaman layar yang menampilkan *progress bar* pemutar video (mis. `0:18 / 2:16`), seluruh timestamp `[MM:SS]` dan perhitungan SLA mengacu pada timer pemutar video asli (mengabaikan jeda diam sebelum *play*).
5. **Konsistensi Transkrip ke Temuan:** Setiap temuan kesalahan diverifikasi ulang terhadap daftar transkrip `[MM:SS]` per pembicara agar AI tidak pernah menuduh kalimat yang sudah terucap sebagai terlewat.

## 🔄 Arsitektur & Alur Data

```mermaid
flowchart LR
    subgraph Client["Browser / Web App (React 19 + Vite)"]
        A[Upload Skrip Mingguan<br/>XLSX / PDF / DOCX] --> B[(IndexedDB<br/>bri_roleplay_evaluator_db)]
        C[Video Queue 1-5<br/>atau Rekam Layar] --> D[Web Audio Vocal Filter<br/>HP 120Hz + Boost 2.5kHz + LP 7.5kHz]
        E[Settings BYOK<br/>localStorage API Key]
    end

    subgraph Ext["Chrome Extension MV3"]
        X1[content-sync.js<br/>Sync Panduan & Key] --> X2[background.js<br/>Service Worker]
        X2 --> X3[offscreen.js<br/>MediaRecorder + Fetch SSE]
        X3 --> X2 --> X4[content-overlay.js<br/>Floating Shadow DOM UI]
    end

    subgraph Backend["API & Gemini Pipeline"]
        F[upload-init / upload-chunk<br/>atau Direct Gemini Upload] --> G[file-status<br/>Wait ACTIVE]
        G --> H[analyze SSE Stream<br/>Auto Model Fallback]
        H --> I[Ringkasan WA + Temuan<br/>& Transkrip MM:SS]
    end

    B --> H
    D --> F
    E --> F
    X3 --> F
```

<details>
<summary><b>🔊 Detail Rantai Filter Audio Vokal (Web Audio API)</b></summary>

Saat opsi **Fokus Suara Peserta** aktif (`src/lib/audioFilter.ts` & `offscreen.js`), aliran audio diproses secara *real-time* sebelum dikodekan:
1. **High-Pass Filter (`120 Hz`, `Q: 0.707`)** — membuang dengung rendah AC, meja, dan *rumble* ruangan.
2. **Peaking Vocal Boost (`2.500 Hz`, `+6 dB`, `Q: 0.9`)** — menonjolkan frekuensi artikulasi vokal manusia agar pengucapan angka & nama lebih tajam.
3. **Low-Pass Filter (`7.500 Hz`, `Q: 0.707`)** — meredam desis tinggi (*hiss*) dan kebisingan latar.
4. **Dynamics Compressor (`threshold: -24 dB`, `ratio: 4:1`)** — menstabilkan volume suara nasabah yang jauh dari mikrofon.

</details>

## ⚡ Model AI & Ketahanan API

| Opsi Model | ID Model | Perilaku & Penggunaan |
| :--- | :--- | :--- |
| **Auto (Direkomendasikan)** | `resolveInitialModel()` | Memilih `gemini-3.6-flash` untuk video `< 2 menit`, `gemini-4-hydrogen` untuk `2–7 menit`, dan `gemini-4-hydrogen-fast` untuk `≥ 7 menit` |
| **Gemini 4 Hydrogen** | `gemini-4-hydrogen` | Akurasi tertinggi untuk audit detail, gestur kompleks, dan verifikasi nominal |
| **Gemini 4 Hydrogen (Cepat)** | `gemini-4-hydrogen-fast` | Lebih cepat dan hemat kuota untuk video berdurasi panjang |
| **Gemini 3.8 Flash** | `gemini-3.8-flash` | Cadangan otomatis jika model utama terkena limit/gangguan |
| **Gemini 3.6 Flash** | `gemini-3.6-flash` | Cepat untuk video singkat dan lapisan *fallback* terakhir |

- **Retry & Fallback Otomatis:** Menangani error `429`, `500`, `502`, `503`, `504` dengan *exponential backoff* (`5s → 10s → 20s`) serta perpindahan otomatis ke model berikutnya dalam rantai `MODEL_CHAIN`.
- **Compact Retry:** Jika respons JSON AI terpotong (`truncated_json` / `empty_response`), sistem otomatis mengirim ulang permintaan dalam mode ringkas sebelum berpindah model.
- **Pembersihan Otomatis:** File video sementara di Gemini Files API otomatis dihapus melalui `POST /api/evaluate/file-delete` setelah analisis selesai atau dibatalkan.

## 📁 Struktur Proyek

```text
Evaluator-BRI/
├── api/evaluate/            # Vercel Serverless/Edge endpoints (upload-init, upload-chunk, file-status, analyze SSE, file-delete)
├── src/
│   ├── App.tsx              # UI utama, antrean 1-5 video, tab hasil, riwayat, Settings BYOK, & Changelog
│   └── lib/
│       ├── evaluatorCore.ts # SYSTEM_INSTRUCTION_V6 (Evidence-First Cross-Check), parser JSON, & formatter WhatsApp
│       ├── evaluator.ts     # Manajemen IndexedDB, antrean, retry/fallback, & Direct BYOK pipeline
│       ├── evaluateHandlers.ts
│       └── audioFilter.ts   # Web Audio API vocal isolation filter
├── public/                  # Aset statis, PWA manifest/SW, & paket evaluator-bri-extension.zip
├── design/                  # Banner repo & referensi desain UI
├── .agents/                 # Aturan peran agen & panduan versioning (MAJOR.MINOR.PATCH)
├── server.ts                # Server Express lokal untuk development & proxy upload/SSE
└── package.json             # Script dev, build, dan pack:ext
```

## 🛠️ Tech Stack

<p>
  <kbd> ⚛️ React 19 </kbd> &nbsp;
  <kbd> 📘 TypeScript </kbd> &nbsp;
  <kbd> ⚡ Vite 8 </kbd> &nbsp;
  <kbd> 🎨 Tailwind CSS v4 </kbd> &nbsp;
  <kbd> ✨ Google Gemini AI </kbd> &nbsp;
  <kbd> ▲ Vercel </kbd> &nbsp;
  <kbd> 🚂 Express </kbd> &nbsp;
  <kbd> 🧩 Chrome MV3 </kbd>
</p>

## 🚀 Cara Pakai & Pengembangan

1. Buka **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** dan masuk ke tab **Settings** untuk memasukkan **Gemini API Key** pribadi.
2. Unggah file skrip/panduan roleplay minggu ini (`.xlsx`, `.xls`, `.pdf`, atau `.docx`) — data tersimpan otomatis di browser dengan periode aktif Senin–Minggu.
3. Pilih mode model (**Auto** direkomendasikan) dan pastikan opsi **Fokus Suara Peserta** aktif bila rekaman berisik.
4. Unggah 1–5 video (atau gunakan **Ekstensi Chrome** untuk rekam langsung dari tab QA), lalu salin hasilnya langsung ke WhatsApp.

<details id="-ekstensi-chrome-one-click-recorder">
<summary><b>🧩 Ekstensi Chrome (One-Click Recorder & Floating Overlay)</b></summary>

Ekstensi MV3 berjalan terpisah agar auditor dapat merekam tab pemutar video QA UKO tanpa mengunduh file video secara manual:
1. Unduh `evaluator-bri-extension.zip` dari banner di **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** lalu ekstrak ke satu folder.
2. Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, lalu pilih folder hasil ekstrak.
3. Buka web Evaluator BRI sekali agar `content-sync.js` menyinkronkan panduan mingguan, pilihan model, dan API Key ke `chrome.storage.local`.
4. Di tab video roleplay, klik ikon ekstensi → pilih mode **Tab** atau **Layar** → klik **Mulai Rekam** → klik **Stop & Analisis Sekarang** pada *floating overlay*.

> [!NOTE]
> Karena aturan Chrome Manifest V3 tidak memberi akses `chrome.storage` di dalam *offscreen document* dan membatasi pengiriman `Blob` besar lewat `sendMessage`, `background.js` mengirimkan konfigurasi `webSync` serta durasi asli `<video>` ke `offscreen.js`, lalu `offscreen.js` menjalankan upload dan *streaming* SSE secara langsung.

</details>

<details>
<summary><b>💻 Menjalankan Secara Lokal & Aturan Rilis (Development)</b></summary>

```bash
git clone [https://github.com/Rayzen1910/Evaluator-BRI.git](https://github.com/Rayzen1910/Evaluator-BRI.git)
cd Evaluator-BRI
npm install
npm run dev
```

- **Packaging Ekstensi:** Jalankan `npm run pack:ext` setiap kali memperbarui folder ekstensi untuk memperbarui `public/evaluator-bri-extension.zip`.
- **Build Produksi & Cek Tipe:** `npx tsc --noEmit && npm run build`.
- **Aturan Versioning (`MAJOR.MINOR.PATCH`):** Perubahan kecil menaikkan `PATCH` (maks `99`), perubahan fitur besar menaikkan `MINOR` dan mereset `PATCH` ke `0` (jika `MINOR` mencapai `9` dan ada pembaruan besar, `MAJOR` naik dan reset ke `.0.0`).

> [!TIP]
> Tidak perlu konfigurasi `.env` untuk pemakaian normal—cukup masukkan Gemini API Key di menu **Settings** aplikasi.

</details>
