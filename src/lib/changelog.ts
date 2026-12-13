export const CURRENT_APP_VERSION = '1.7.7';
export const LAST_SEEN_VERSION_KEY = 'last_seen_version';

export interface ChangelogEntry {
  version: string;
  title: string;
  summary: string;
  highlights: string[];
  isLatest?: boolean;
}

export const CHANGELOG_DATA: ChangelogEntry[] = [
  {
    version: '1.7.7',
    title: 'v1.7.7 (Terbaru) — Auto Kembali Gemini-Only, OpenRouter & Groq Dihapus',
    isLatest: true,
    summary:
      'Integrasi OpenRouter dan Groq Whisper dihapus: pemilih model, mode Auto, dan rantai fallback kini murni Gemini (4 Hydrogen → 4 Hydrogen Cepat → 3.8 Flash → 3.6 Flash). Kolom API Key OpenRouter/Groq dan panduan opsionalnya di Pengaturan juga dihapus; kunci lama yang tersimpan di perangkat tidak lagi dibaca.',
    highlights: [
      'Model OpenRouter meta/muse-ember-1.1:free dan nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free dihapus dari pemilih model',
      'Handler audio-frame OpenRouter/Groq Whisper (transkripsi WAV, frame JPEG, panggilan OpenRouter) dihapus dari jalur evaluasi langsung maupun server',
      'Auto (resolveInitialModel) dan MODEL_CHAIN kembali eksklusif Gemini sesuai urutan hydrogen → hydrogen-fast → 3.8-flash → 3.6-flash',
      'Input OpenRouter API Key, Groq API Key, dan accordion Panduan OpenRouter & Groq dihapus dari menu Settings',
    ],
  },
  {
    version: '1.7.6',
    title: 'v1.7.6 — Auto: Fallback Otomatis OpenRouter ke Gemini',
    summary:
      'Di mode Auto, bila model OpenRouter :free gagal permanen (HTTP 401, 402, atau 429 free-models-per-day), evaluasi langsung beralih ke rantai Gemini tanpa mencoba model OpenRouter lain atau mengulang backoff. Transkrip Groq Whisper yang sudah dibuat sebelum kegagalan dipakai ulang sebagai konteks tambahan pada prompt Gemini.',
    highlights: [
      'Auto + OpenRouter 401/402/429 (free-models-per-day) → lewati sisa model OpenRouter, langsung Gemini 4 Hydrogen → 4 Hydrogen Cepat → 3.8 Flash → 3.6 Flash',
      'Transkrip Groq Whisper bertimestamp yang sudah dibuat diteruskan ke prompt fallback Gemini (jalur API key pribadi maupun server) dan dipakai ulang antarpercobaan OpenRouter agar tidak mentranskripsi ulang',
      'Pilihan model manual (termasuk OpenRouter manual) tidak berubah dan tetap satu model tanpa fallback Gemini',
    ],
  },
  {
    version: '1.7.5',
    title: 'v1.7.5 — Mode Auto Prioritaskan OpenRouter + Groq',
    summary:
      'Mode Auto kini memeriksa kunci OpenRouter dan Groq di perangkat: bila keduanya terisi, evaluasi dimulai dari Muse Ember 1.1 (Free) lewat OpenRouter, dengan fallback ke Nemotron 3 Nano Omni (Free) lalu rantai Gemini. Tanpa kedua kunci, Auto tetap memakai rantai Gemini standar sesuai durasi video.',
    highlights: [
      'Auto + openrouter_api_key & groq_api_key terisi → rute pertama meta/muse-ember-1.1:free, fallback nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free, lalu Gemini',
      'Pilihan model manual (termasuk OpenRouter manual) tidak berubah dan tetap satu model',
      'Redaksi disclaimer AI digeneralisasi dari "Gemini adalah AI..." menjadi "Sistem ini adalah AI..." di kedua lokasi UI',
    ],
  },
  {
    version: '1.7.4',
    title: 'v1.7.4 — Panduan Opsional OpenRouter & Groq di Pengaturan API Key',
    summary:
      'Panduan langkah-demi-langkah OpenRouter dan Groq kini tersedia sebagai accordion opsional di bawah kolom API key pada Pengaturan, sehingga setup default Gemini tetap ringkas.',
    highlights: [
      'Accordion "Panduan OpenRouter & Groq (Opsional)" tertutup secara default di bawah input OpenRouter dan Groq',
      'Tautan langsung openrouter.ai/keys untuk model :free dan console.groq.com/keys untuk transkripsi Whisper gratis, dengan catatan hanya perlu saat beralih dari Gemini',
      'Gaya mengikuti accordion panduan yang sudah ada; alur Gemini, OpenRouter :free, dan Groq Whisper tidak berubah',
    ],
  },
  {
    version: '1.7.3',
    title: 'v1.7.3 — OpenRouter :free via Groq Whisper + Frame JPEG (Saldo $0)',
    summary:
      'Model OpenRouter :free tidak lagi menerima upload video mentah. Audio video ditranskripsi di browser dengan Groq Whisper, lalu OpenRouter menerima transkrip bertimestamp + sampai 12 frame JPEG, sehingga bisa berjalan dengan saldo $0.',
    highlights: [
      'Groq API Key opsional (wajib untuk model OpenRouter :free) di Settings > Konfigurasi API Key, tersimpan sebagai groq_api_key di perangkat',
      'Audio diekstrak di browser menjadi WAV 16kHz mono lalu ditranskripsi via Groq whisper-large-v3-turbo (language: id, verbose_json) menjadi transkrip [MM:SS]',
      'Sampai 12 frame JPEG tersebar merata diambil via <canvas> dan dikirim sebagai image_url bersama SYSTEM_INSTRUCTION_V6 dan panduan resmi ke OpenRouter',
      'Semua API key (termasuk Groq gsk_*) disensor dari pesan error; alur Gemini (server, BYOK, fallback, antrean) tidak berubah',
    ],
  },
  {
    version: '1.7.2',
    title: 'v1.7.2 — Dukungan OpenRouter Free Omni-Modal (Opsional)',
    summary:
      'Model Muse Ember 1.1 (Free) dan Nemotron 3 Nano Omni (Free) dari OpenRouter kini dapat dipilih sebagai alternatif Gemini, dengan OpenRouter API Key opsional yang tersimpan terpisah di perangkat.',
    highlights: [
      'Pilihan model baru di pemilih model: Muse Ember 1.1 (Free) dan Nemotron 3 Nano Omni (Free) lewat OpenRouter',
      'Pengaturan OpenRouter API Key opsional di Settings > Konfigurasi API Key (tersimpan sebagai openrouter_api_key) tanpa mengubah Gemini API Key',
      'Saat model OpenRouter dipilih, video dikirim langsung sebagai video_url base64 ke OpenRouter bersama SYSTEM_INSTRUCTION_V6 dan panduan resmi, lalu hasilnya diparsing menjadi JSON evaluasi yang sama',
      'API key disensor dari pesan error; alur Gemini (server, BYOK, fallback, antrean) tidak berubah',
    ],
  },
  {
    version: '1.7.1',
    title: 'v1.7.1 — Reasoning-First Schema & Validasi Otomatis Pass 2',
    summary:
      'Tahap 2 kini memakai responseJsonSchema reasoning-first (scriptChecklist wajib pertama sebelum kesimpulan) dan post-validasi TypeScript deterministik untuk menyelaraskan findings, ringkasan WhatsApp, dan status SLA dengan durasi video.',
    highlights: [
      'scriptChecklist (point/met/timestamp/evidence) menjadi field pertama JSON Pass 2 agar seluruh poin skrip diaudit sebelum temuan dan kesimpulan ditulis',
      'Temuan substantif tidak lagi bisa hilang menjadi ringkasan "Tidak ada revisi..." kosong; catatan artikulasi/audio kurang jelas dibuang dari whatsappLines',
      'slaStatus diperiksa terhadap durasi video sumber sehingga total durasi dan LULUS/MELEBIHI SLA tetap akurat',
      'Alur dua tahap, fallback 1 Auto + 4 model, retry/backoff 5s/10s/20s, dan tampilan hasil tetap sama',
    ],
  },
  {
    version: '1.7.0',
    title: 'v1.7.0 — Two-Pass: Observasi Video Murni + Audit Skrip',
    summary:
      'Evaluasi kini berjalan dua tahap: Tahap 1 mendengarkan video tanpa skrip untuk menyusun transkrip verbatim dan observasi visual, lalu Tahap 2 mengaudit kesesuaian skrip secara teks untuk menghasilkan JSON final.',
    highlights: [
      'Tahap 1 menempatkan video sebelum prompt tanpa panduan/skrip, memakai mediaResolution HIGH (fallback aman bila tidak didukung)',
      'Tahap 2 mengirim hasil observasi + panduan resmi + SYSTEM_INSTRUCTION_V6 secara teks saja dengan temperature 0.1',
      'Progres UI menampilkan "Tahap 1/2: Mendengarkan audio & menyusun transkrip..." lalu "Tahap 2/2: Mengaudit kesesuaian skrip..."',
      'Fallback 1 Auto + 4 model, retry/backoff 5s/10s/20s, jeda antrean 10 detik, dan format ringkasan WhatsApp tetap sama',
    ],
  },
  {
    version: '1.6.1',
    title: 'v1.6.1 — Fokus Suara Peserta Selalu Aktif',
    summary:
      'Opsi "Fokus Suara Peserta" tidak lagi berupa centang manual. Penyaringan suara latar (adzan & kebisingan) kini otomatis aktif pada setiap evaluasi.',
    highlights: [
      'Kartu centang "Fokus Suara Peserta (Saring Suara Adzan & Kebisingan Latar)" dihapus dari tab Evaluasi',
      'Filter vokal dan instruksi AI untuk mengabaikan suara latar selalu berjalan tanpa perlu diaktifkan',
      'Alur upload, antrean video, dan tampilan hasil tidak berubah',
    ],
  },
  {
    version: '1.6.0',
    title: 'v1.6.0 — Tampilan Upload & Hasil Lebih Bersih',
    summary:
      'Pemutar pratinjau video inline dihapus agar alur upload, antrean, dan hasil evaluasi tetap ringkas. Timestamp [MM:SS] kini tampil sebagai badge statis yang rapi.',
    highlights: [
      'Pemutar <video> inline beserta object URL dan auto-play-nya dihapus dari tampilan upload maupun hasil',
      'Timestamp [MM:SS] pada transkrip dan temuan menjadi badge statis tanpa handler seek',
      'Kartu antrean video, progress bar evaluasi, tab ringkasan/transkrip/laporan lengkap, dan Salin WhatsApp tetap berfungsi',
    ],
  },
  {
    version: '1.5.1',
    title: 'v1.5.1 — Pratinjau Video Adaptif Potret & Lanskap',
    summary:
      'Wadah pemutar video kini mengikuti rasio asli video. Video potret (9:16) tampil ringkas tanpa bilah hitam lebar di samping, sedangkan video lanskap tetap melebar rapi hingga lebar kontainer.',
    highlights: [
      'Wrapper video memakai fit-content terpusat (w-fit max-w-full) sehingga tidak lagi dipaksa aspect-video penuh',
      'Video memakai w-auto h-auto max-h-[65vh] agar potret tetap proporsional dan lanskap tetap tajam',
      'Kontrol, subtitle, auto-play, dan seek timestamp [MM:SS] tidak berubah',
    ],
  },
  {
    version: '1.5.0',
    title: 'v1.5.0 — Pratinjau Video Lokal & Seek Timestamp',
    summary:
      'Pemutar video lokal langsung tampil begitu video dipilih/direkam, otomatis diputar senyap selama evaluasi AI berjalan, dan timestamp transkrip dapat diklik untuk melompat ke momen video.',
    highlights: [
      'Pratinjau video lokal dengan kontrol penuh tampil segera setelah upload atau rekam tab, sebelum evaluasi dimulai',
      'Auto-play senyap saat evaluasi berjalan (upload/analisis) dengan opsi unmute & scrub manual',
      'Object URL dibersihkan otomatis saat ganti video, hapus antrean, atau keluar halaman agar memori tetap ringan',
      'Timestamp [MM:SS] pada ringkasan, transkrip, dan temuan bisa diklik untuk seek ke video',
    ],
  },
  {
    version: '1.4.4',
    title: 'v1.4.4 — Blind Literal Audio Transcription & Modifier Guard',
    summary:
      'Penambahan aturan Blind Literal Audio Transcription pada SYSTEM_INSTRUCTION_V6 dan VOCAL_ISOLATION_INSTRUCTION untuk mencegah autokoreksi nominal rupiah mengikuti skrip.',
    highlights: [
      'Blind Literal Audio Transcription: wajib transkripsi angka persis sesuai audio tanpa autokoreksi dari skrip/judul',
      'Modifier & Math Guard: fokus akhiran angka ("lima puluh", "dua puluh", "lima ratus", "lima ribu") dan verifikasi lembar × pecahan terhadap transkrip literal',
    ],
  },
  {
    version: '1.4.3',
    title: 'v1.4.3 — Hardening Prompt Evaluasi (Audio, Oklusi, SLA & Sinkronisasi Output)',
    summary:
      'Penyempurnaan SYSTEM_INSTRUCTION_V6 untuk mencegah temuan palsu akibat oklusi/buffering, memverifikasi matematika pecahan, fleksibilitas edukasi SLA, pencocokan sheet Excel, dan sinkronisasi ketat whatsappLines.',
    highlights: [
      'Audio & Math Guard: verifikasi matematika pecahan uang dan toleransi suara nasabah pelan/off-camera',
      'Occlusion & Lag Guard: larangan menandai gestur terhalang tubuh nasabah atau buffering singkat sebagai cut',
      'Edukasi SLA & Sheet Matching: pengecualian edukasi di tengah/akhir transaksi serta pencocokan sheet QMS/NON QMS & WIC/Existing',
      'Strict Output Sync: whatsappLines wajib sinkron dengan findings/technicalStatus dan fallback nama dari filename/judul',
    ],
  },
  {
    version: '1.4.2',
    title: 'v1.4.2 — Aturan Bukti Postur Berdiri/Duduk Teller',
    summary:
      'Pencegahan temuan palsu "duduk" saat tubuh bagian bawah Teller tertutup meja counter tanpa bukti visual yang jelas.',
    highlights: [
      'Larangan menandai Teller "duduk" jika tubuh bawah/kursi terhalang meja counter tanpa bukti visual jelas',
      'Jika postur atas normal/tegak saat terhalang counter, postur berdiri dianggap patuh dan tidak dicatat sebagai kesalahan',
    ],
  },
  {
    version: '1.4.1',
    title: 'v1.4.1 — Verifikasi Ketat Nominal Transaksi Teller',
    summary:
      'Pengetatan aturan evaluasi untuk mendeteksi selisih nominal rupiah pada roleplay Teller agar tidak terlewat.',
    highlights: [
      'Cross-check wajib nominal rupiah (termasuk digit ribuan/puluhan ribu) antara nasabah, readback Teller, dan skrip/judul video',
      'Larangan keras output "Tidak ada revisi" jika terdapat kesalahan atau selisih nominal transaksi',
    ],
  },
  {
    version: '1.4.0',
    title: 'v1.4.0 — Akurasi Evaluasi, Player & Ekstensi',
    summary:
      'Perbaikan pengecekan nama peserta, peningkatan akurasi durasi video player, penghapusan fitur notifikasi, serta pembaruan Ekstensi Chrome.',
    highlights: [
      'Perbaikan pengecekan nama peserta agar lebih akurat sesuai data roleplay',
      'Peningkatan akurasi pembacaan & tampilan durasi pada video player',
      'Penghapusan fitur notifikasi pengingat agar antarmuka lebih ringkas',
      'Pembaruan paket & sinkronisasi Ekstensi Chrome',
    ],
  },
  {
    version: '1.3.1',
    title: 'v1.3.1 — Ekstensi Chrome Khusus Desktop',
    summary:
      'Penambahan paket download & panduan instalasi Ekstensi Chrome (One-Click Recorder & Floating AI) khusus tampilan desktop/laptop, serta tombol Read more untuk meringkas riwayat versi lama di Settings.',
    highlights: [
      'Banner & tombol download Ekstensi Chrome (.zip) khusus desktop di tab Input & Panduan',
      'Sinkronisasi otomatis skrip mingguan, model AI, dan API Key pribadi dari website ke ekstensi',
      'Tombol Read more di Riwayat Update Settings agar halaman tetap ringkas',
    ],
  },
  {
    version: '1.3.0',
    title: 'v1.3.0 — API Key Pribadi, Video 10 Menit & Push',
    summary:
      'Pemulihan input API Key Gemini pribadi (1 orang 1 kunci) beserta panduannya, perbaikan error upload/CORS (400 & Failed to fetch) untuk video durasi hingga 10 menit, optimasi mode Auto, serta dukungan Web Push & notifikasi APK.',
    highlights: [
      'Halaman awal & menu Settings untuk API Key Gemini pribadi (1 orang 1 kunci) + panduan aistudio.google.com/apikeys',
      'Jalur langsung browser-to-Gemini untuk API Key pribadi: bebas error 400 granularity, bebas Failed to fetch, dan bebas batas 4.5 MB',
      'Optimasi video 10 menit: mode Auto memilih Gemini 4 Hydrogen Cepat untuk video ≥7 menit agar cepat & JSON tidak terpotong',
      'Dukungan Web Push (PWA) & notifikasi native APK (Median/OneSignal) untuk pengingat Minggu 21.00 WIB',
    ],
  },
  {
    version: '1.2.0',
    title: 'v1.2.0 — Navigasi, Pengingat & Pengaturan',
    summary:
      'Penambahan Pop-up info update otomatis per versi, Bottom Navigation Bar (Evaluasi & Settings), notifikasi pengingat otomatis setiap Minggu pukul 21.00 (H-3 jam masa berlaku file panduan), sistem evaluasi AI server-side, dan pusat bantuan QA.',
    highlights: [
      'Bottom Navigation Bar (Evaluasi & Settings) ramah satu tangan di HP',
      'Notifikasi pengingat mingguan otomatis tiap Minggu pukul 21.00 WIB + tombol Tes Notifikasi',
      'Pemrosesan evaluasi Gemini AI terintegrasi di server dengan fallback model otomatis',
      'Pop-up info update ("What\'s New") otomatis 1x setiap ada versi baru',
      'Pusat bantuan & kontak langsung QA (Fatar Dhani Muhasibi) via WhatsApp',
    ],
  },
  {
    version: '1.1.0',
    title: 'v1.1.0 — Pembaruan Kriteria & Stabilitas',
    summary:
      'Penyesuaian sapaan nasabah sesuai gender (Bapak/Ibu/Mas/Mbak), fleksibilitas penyebutan KTP dan info antrean, pemisahan tab hasil analisis, penyaringan suara latar (adzan), serta sistem auto-fallback multi-model AI.',
    highlights: [
      'Antrean multi-video (maks. 5 video) dengan wadah tab hasil terpisah per video',
      'Mode Auto pemilihan model AI + fallback otomatis anti-traffic (429/503)',
      'Filter Fokus Suara Peserta (saring suara adzan & kebisingan latar) + lip-sync',
    ],
  },
  {
    version: '1.0.0',
    title: 'v1.0.0 — Rilis Perdana',
    summary:
      'Peluncuran fitur evaluasi video roleplay berbasis skrip Excel/PDF, transkrip otomatis, pengecekan dialog/gestur/SLA, dan generator ringkasan siap kirim WhatsApp.',
    highlights: [
      'Upload multi-file panduan (.xlsx, .xls, .pdf, .docx) dengan reset otomatis tiap Senin',
      'Transkrip lengkap bertimestamp, catatan ketidaksesuaian, dan copy ringkasan WhatsApp',
    ],
  },
];
