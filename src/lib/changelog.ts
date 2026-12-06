export const CURRENT_APP_VERSION = '1.2.0';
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
    version: '1.2.0',
    title: 'v1.2.0 (Terbaru) — Navigasi, Pengingat & Pengaturan',
    isLatest: true,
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
