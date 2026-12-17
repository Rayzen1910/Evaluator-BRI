<div align="center">

<img src="./design/banner.jpeg" alt="Evaluator Roleplay BRI Banner" width="100%" />

<h1>Evaluator Roleplay BRI</h1>

<p><strong>Aplikasi web &amp; ekstensi Chrome untuk menilai video roleplay layanan nasabah BRI secara otomatis menggunakan Gemini AI — mulai dari cek nominal, nama di skrip, gestur, hitungan SLA, hingga ringkasan siap kirim ke WhatsApp.</strong></p>

<p>
  <a href="https://evaluatorbri.vercel.app"><kbd> 🌐 &nbsp;Live App: evaluatorbri.vercel.app </kbd></a> &nbsp;
  <kbd> 🏷️ &nbsp;v2.1.0 </kbd> &nbsp;
  <a href="#-ekstensi-chrome-rekam-1-klik"><kbd> 🧩 &nbsp;Chrome Extension (MV3) </kbd></a> &nbsp;
  <a href="https://github.com/Rayzen1910/Evaluator-BRI/issues"><kbd> 🐛 &nbsp;Laporkan Bug </kbd></a>
</p>

<p>
  <a href="#-cara-kerja">Cara Kerja</a> &nbsp;·&nbsp;
  <a href="#-fitur-unggulan">Fitur</a> &nbsp;·&nbsp;
  <a href="#-peran-yang-dinilai">Peran Layanan</a> &nbsp;·&nbsp;
  <a href="#-cara-pakai">Cara Pakai</a> &nbsp;·&nbsp;
  <a href="#-detail-teknis--developer">Info Teknis</a>
</p>

</div>

---

> [!IMPORTANT]
> **Pakai API Key Pribadi (BYOK):** Setiap pengguna memasukkan **Gemini API Key** masing-masing di menu **Settings**. Data panduan dan riwayat tersimpan langsung di browser pengguna, sehingga aman dan tidak berebut kuota.

## 🔄 Cara Kerja

```mermaid
flowchart LR
    A["1. Upload Skrip Mingguan<br/>Excel / PDF / Word"] --> C["3. Filter Suara & Audit AI<br/>Cek Nominal, Nama, Gestur, SLA"]
    B["2. Upload Video / Rekam Layar<br/>Hingga 5 Video atau Ekstensi"] --> C
    C --> D["4. Hasil Siap Pakai<br/>Ringkasan WA, Temuan & Transkrip"]
```

## ✨ Fitur Unggulan

| Fitur | Apa Manfaatnya? |
| :--- | :--- |
| **Upload Panduan Mingguan** | Cukup unggah file skrip `.xlsx`, `.xls`, `.pdf`, atau `.docx` sekali seminggu (otomatis tersimpan Senin–Minggu) |
| **Audit Cerdas & Teliti** | AI mengecek silang nominal uang, penyebutan nama sesuai skrip, gestur wajib, dan batas waktu SLA |
| **Multi-Video & Filter Suara** | Bisa menilai 1–5 video sekaligus dengan penyaring kebisingan latar agar suara peserta terdengar jelas |
| **Ekstensi Chrome (1-Klik)** | Rekam video langsung dari tab dashboard QA tanpa perlu mengunduh file video ke laptop |
| **Siap Salin ke WhatsApp** | Hasil langsung diringkas rapi dengan timestamp `[MM:SS]` yang bisa diklik dan disalin |

## 🎯 Peran yang Dinilai

| Peran | Fokus Penilaian |
| :--- | :--- |
| **Satpam / GM** | Salam pembuka, gestur namaste, penggalian kebutuhan, pemberian nomor antrean, & *closing* |
| **Teller** | Panggil antrean berdiri, cek KTP/WIC, **ketepatan nominal & pecahan**, validasi, edukasi, & **batas SLA 02:00** |
| **Customer Service** | Penggalian kebutuhan, penjelasan produk/biaya/risiko, verifikasi dokumen, & solusi |
| **Universal Banker** | Kombinasi layanan transaksi dan konsultasi produk secara menyeluruh |

## 🚀 Cara Pakai

1. Buka **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** → masuk ke tab **Settings** → masukkan **Gemini API Key** pribadi.
2. Unggah file skrip/panduan roleplay minggu ini (`.xlsx`, `.xls`, `.pdf`, atau `.docx`).
3. Pilih model AI (**Auto** direkomendasikan — otomatis menyesuaikan durasi video dan berpindah ke model cadangan jika limit).
4. Unggah 1–5 video (atau gunakan **Ekstensi Chrome**), lalu klik **Mulai Evaluasi Video**.

<details id="-ekstensi-chrome-rekam-1-klik">
<summary><b>🧩 Ekstensi Chrome (Rekam 1-Klik dari Tab QA)</b></summary>

1. Unduh paket ekstensi dari banner di **[evaluatorbri.vercel.app](https://evaluatorbri.vercel.app)** lalu ekstrak ke satu folder.
2. Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, lalu pilih folder tersebut.
3. Buka web Evaluator BRI sekali agar panduan dan API Key otomatis tersinkron ke ekstensi.
4. Buka tab video roleplay → klik ikon ekstensi → pilih **Mulai Rekam** → klik **Stop & Analisis Sekarang**.

</details>

<details id="-detail-teknis--developer">
<summary><b>🛠️ Detail Teknis, Struktur Proyek &amp; Menjalankan Lokal (Untuk Developer)</b></summary>

### Tech Stack
<p>
  <kbd> ⚛️ React 19 </kbd> &nbsp;
  <kbd> 📘 TypeScript </kbd> &nbsp;
  <kbd> ⚡ Vite 8 </kbd> &nbsp;
  <kbd> 🎨 Tailwind CSS v4 </kbd> &nbsp;
  <kbd> ✨ Google Gemini AI </kbd> &nbsp;
  <kbd> ▲ Vercel </kbd> &nbsp;
  <kbd> 🧩 Chrome MV3 </kbd>
</p>

### Cara Kerja Internal
- **Penyimpanan Lokal:** Panduan mingguan disimpan di `IndexedDB` (`bri_roleplay_evaluator_db`), sedangkan API Key & pilihan model di `localStorage`.
- **Ketahanan API:** Pilihan **Auto** memakai `gemini-3.6-flash` (`< 2 menit`), `gemini-4-hydrogen` (`2–7 menit`), dan `gemini-4-hydrogen-fast` (`≥ 7 menit`) dengan *retry* otomatis dan *fallback* berantai.
- **Filter Audio:** Menggunakan *Web Audio API* (*High-Pass 120 Hz*, *Vocal Boost 2.5 kHz*, *Low-Pass 10.5 kHz*, dan *Compressor*) sebelum video dikirim ke AI.
- **Transkripsi Audio 16 kHz:** Suara video diubah menjadi tulisan dengan kualitas 16 kHz, sehingga kata, angka, dan istilah BRI lebih mudah dikenali dengan tepat.
- **Evaluasi Paralel:** Pemeriksaan gambar dan suara dijalankan bersamaan agar hasil lebih cepat muncul tanpa mengulang dari awal.
- **Sinkron QR di Android:** Memindai kode QR di HP Android langsung menyamakan kunci, panduan, dan riwayat dengan laptop, termasuk saat aplikasi terbuka di latar belakang.

### Struktur Folder
```text
Evaluator-BRI/
├── api/evaluate/            # Endpoint upload-init, upload-chunk, file-status, analyze (SSE), file-delete
├── src/App.tsx              # UI utama, antrean 1-5 video, riwayat, Settings BYOK, & Changelog
├── src/lib/evaluatorCore.ts # Prompt audit (SYSTEM_INSTRUCTION_V6) & formatter hasil WhatsApp
├── src/lib/evaluator.ts     # Manajemen IndexedDB, antrean, & fallback model
├── src/lib/audioFilter.ts   # Filter isolasi suara peserta
├── public/                  # Aset PWA & paket evaluator-bri-extension.zip
└── server.ts                # Server Express untuk development lokal
```

### Menjalankan Secara Lokal
```bash
git clone [https://github.com/Rayzen1910/Evaluator-BRI.git](https://github.com/Rayzen1910/Evaluator-BRI.git)
cd Evaluator-BRI
npm install
npm run dev
```

- Jalankan `npm run pack:ext` untuk memperbarui `public/evaluator-bri-extension.zip` setelah mengubah ekstensi.
- Tidak perlu mengisi `.env` untuk pemakaian normal—cukup masukkan Gemini API Key di menu **Settings**.

</details>
