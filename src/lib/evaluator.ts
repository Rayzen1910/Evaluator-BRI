import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface GuideItem {
  id: string;
  name: string;
  type: 'excel' | 'pdf' | 'docx';
  meta: string;
  text: string;
}

export interface TranscriptRow {
  time: string;
  role: string;
  text: string;
}

export interface FindingItem {
  time: string;
  wrong: string;
  shouldBe: string;
}

export interface EvaluationRecord {
  id: string;
  participantName: string;
  videoName: string;
  createdAt: string;
  roleBadge: string;
  guideFile: string;
  slaStatus: string;
  technicalStatus: string;
  whatsappLines: string[];
  transcript?: TranscriptRow[];
  findings?: FindingItem[];
  rawMarkdown?: string;
}

export const STORAGE_KEYS = {
  CUSTOM_API_KEY: 'custom_gemini_api_key',
  API_KEY: 'bri_eval_gemini_key',
  LEGACY_API_KEY: 'gemini_api_key',
  MODEL_ID: 'bri_eval_gemini_model',
  GUIDES: 'bri_roleplay_guides_v1',
  WEEK_ID: 'bri_roleplay_week_id_v1',
  HISTORY: 'bri_roleplay_history_v1',
} as const;

export interface GeminiModelOption {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  pros: string;
  cons: string;
}

export const AUTO_MODEL_OPTION: GeminiModelOption = {
  id: 'auto',
  label: 'Auto (Direkomendasikan)',
  shortLabel: 'Auto',
  badge: 'Pintar & Hemat',
  pros: 'Memilih model paling pas otomatis dari durasi video (<2 mnt: Flash Lite, 2–6 mnt: 3.8 Flash, >6 mnt: Hydrogen) + cadangan otomatis jika penuh.',
  cons: 'Model yang dipakai menyesuaikan panjang video agar tetap cepat dan hemat kuota gratis.',
};

export const FREE_GEMINI_MODELS: GeminiModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    shortLabel: '4 Hydrogen',
    badge: 'Rekomendasi',
    pros: 'Paling pintar & teliti membaca ucapan, gerakan tubuh, dan kecocokan skrip.',
    cons: 'Prosesnya sedikit lebih lama dan batas pemakaian gratis hariannya lebih cepat habis.',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    shortLabel: '3.8 Flash',
    badge: 'Seimbang',
    pros: 'Prosesnya cepat dan kuota gratis hariannya lebih banyak untuk menilai banyak video.',
    cons: 'Ketelitiannya sedikit di bawah Hydrogen, terutama untuk gerakan kecil atau video panjang.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    shortLabel: '3.5 Flash-Lite',
    badge: 'Tercepat',
    pros: 'Paling cepat selesai dan paling hemat kuota gratis, cocok untuk video singkat.',
    cons: 'Penilaiannya lebih ringkas, jadi bisa melewatkan kesalahan kecil pada video yang panjang.',
  },
];

export const ALL_MODEL_OPTIONS: GeminiModelOption[] = [AUTO_MODEL_OPTION, ...FREE_GEMINI_MODELS];

export const DEFAULT_GEMINI_MODEL = AUTO_MODEL_OPTION.id;

const IDB_NAME = 'bri_roleplay_evaluator_db';
const IDB_STORE = 'weekly_guides';
const IDB_KEY = 'current_week';

export interface StoredGuidesPayload {
  weekId: string;
  guides: GuideItem[];
}

export function safeGetItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetItem(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveItem(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function getDefaultEnvApiKey(): string {
  const envKey = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_GEMINI_API_KEY;
  return (envKey || '').trim();
}

export function getCustomStoredApiKey(): string {
  const custom = safeGetItem(STORAGE_KEYS.CUSTOM_API_KEY);
  if (custom && custom.trim()) return custom.trim();
  const prev = safeGetItem(STORAGE_KEYS.API_KEY);
  if (prev && prev.trim()) {
    safeSetItem(STORAGE_KEYS.CUSTOM_API_KEY, prev.trim());
    return prev.trim();
  }
  const legacy = safeGetItem(STORAGE_KEYS.LEGACY_API_KEY);
  if (legacy && legacy.trim()) {
    safeSetItem(STORAGE_KEYS.CUSTOM_API_KEY, legacy.trim());
    return legacy.trim();
  }
  return '';
}

export function getInitialApiKey(): string {
  return getCustomStoredApiKey() || getDefaultEnvApiKey();
}

function openGuidesDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB tidak tersedia'));
      return;
    }
    const req = window.indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Gagal membuka IndexedDB'));
  });
}

export async function loadGuidesFromStorage(): Promise<StoredGuidesPayload | null> {
  try {
    const db = await openGuidesDB();
    const result = await new Promise<StoredGuidesPayload | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as StoredGuidesPayload | undefined) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (result && Array.isArray(result.guides)) {
      return result;
    }
  } catch {
    // Fallback to localStorage
  }

  const rawGuides = safeGetItem(STORAGE_KEYS.GUIDES);
  const storedWeekId = safeGetItem(STORAGE_KEYS.WEEK_ID);
  if (rawGuides && storedWeekId) {
    try {
      const parsed = JSON.parse(rawGuides);
      if (Array.isArray(parsed)) {
        return { weekId: storedWeekId, guides: parsed };
      }
    } catch {
      // ignore
    }
  }
  return storedWeekId ? { weekId: storedWeekId, guides: [] } : null;
}

export async function saveGuidesToStorage(payload: StoredGuidesPayload): Promise<void> {
  safeSetItem(STORAGE_KEYS.WEEK_ID, payload.weekId);
  try {
    const db = await openGuidesDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(payload, IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // Fallback to localStorage if IndexedDB fails
    safeSetItem(STORAGE_KEYS.GUIDES, JSON.stringify(payload.guides));
  }
  // Keep lightweight localStorage sync if small enough
  safeSetItem(STORAGE_KEYS.GUIDES, JSON.stringify(payload.guides));
}

export async function clearGuidesFromStorage(newWeekId: string): Promise<void> {
  safeRemoveItem(STORAGE_KEYS.GUIDES);
  safeSetItem(STORAGE_KEYS.WEEK_ID, newWeekId);
  try {
    const db = await openGuidesDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put({ weekId: newWeekId, guides: [] }, IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

/**
 * Menghitung tanggal hari Senin terdekat sebelumnya pada pukul 00:00 waktu lokal.
 * Contoh: Sabtu/Minggu tetap mengacu pada Senin minggu berjalan; begitu masuk Senin 00:00 baru, weekId berubah.
 */
export function getMondayOfCurrentWeek(dateInput?: Date | string | number): Date {
  const d = dateInput ? new Date(dateInput) : new Date();
  const day = d.getDay(); // 0 = Minggu, 1 = Senin, ..., 6 = Sabtu
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMonday, 0, 0, 0, 0);
}

export function formatWeekId(mondayDate: Date): string {
  const y = mondayDate.getFullYear();
  const m = String(mondayDate.getMonth() + 1).padStart(2, '0');
  const d = String(mondayDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatIndonesianPeriod(mondayDate: Date): string {
  const sunday = new Date(mondayDate.getFullYear(), mondayDate.getMonth(), mondayDate.getDate() + 6);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `Senin, ${mondayDate.getDate()} ${months[mondayDate.getMonth()]} – Minggu, ${sunday.getDate()} ${months[sunday.getMonth()]} ${sunday.getFullYear()}`;
}

export function formatFileSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const MAX_GUIDE_CHARS = 30_000;

export const SYSTEM_INSTRUCTION_V6 = `Anda adalah "evaluator-roleplay-bri-v6", Evaluator Senior Quality Assurance & Service Excellence Bank Rakyat Indonesia (BRI).
Tugas Anda adalah menilai video roleplay pegawai BRI berdasarkan kumpulan file panduan/skrip resmi yang dilampirkan pada prompt.

ATURAN WAJIB EVALUASI:
0. Validasi Kesesuaian Video & Skrip (WAJIB CEK PERTAMA):
   - Periksa apakah isi video benar-benar merupakan roleplay layanan pegawai BRI DAN skenario/perannya ADA di dalam kumpulan file panduan/skrip yang dilampirkan.
   - Jika video SAMA SEKALI TIDAK NYAMBUNG (misal video hiburan/pribadi/bukan roleplay BRI) ATAU skenario/peran pada video TIDAK ADA dalam daftar panduan yang diunggah:
     Set "isMismatch": true dan isi "mismatchReason" dengan penjelasan singkat & jelas apa isi video sebenarnya dan mengapa tidak cocok dengan skrip/panduan yang diunggah.

1. Auto-Match Skenario & Visual Pemeran:
   - Cocokkan otomatis isi video (seragam, setting ruangan/counter, alur transaksi, dan dialog) dengan peran serta skenario yang paling sesuai dari kumpulan file panduan yang dikirim (Satpam/GM, Teller, Customer Service, atau Universal Banker).
   - Amati secara visual jenis kelamin/sosok pemeran nasabah di video (Bapak/Ibu/Mas/Mbak).

2. Prinsip Penilaian Fleksibel & Substantif (Anti-Nitpicking):
   - Greeting Awal & Sapaan Dinamis: Jika greeting awal tidak menyebut "Bapak/Ibu", tetap anggap sah selama sapaan sesuai sosok nasabah (Bapak/Ibu/Mas/Mbak) disebut pada dialog berikutnya. Sesuaikan panggilan di bagian saran perbaikan dengan sosok pemeran nasabah di video.
   - Penyebutan Nama Nasabah: Posisi penyebutan nama nasabah di awal, tengah, atau akhir kalimat maupun pengulangannya dianggap sah selama wajar dan sopan.
   - Urutan Info Pendukung: Informasi sisa antrean, edukasi produk, atau info tunggu boleh disampaikan di momen mana saja selama alur transaksi pokok tidak terbalik.
   - Substansi Dokumen: Penyebutan "KTP" atau "KTP asli" dianggap benar untuk "KTP Fisik/IKD".
   - Fokus Evaluasi: Fokus pada kelengkapan alur transaksi pokok, ketepatan nominal/produk, gestur wajib (berdiri, namaste, mengarahkan tangan, eye contact, full body), larangan cut/membaca skrip, dan perhitungan durasi SLA yang akurat berdasarkan timestamp.

3. Format Output WAJIB JSON VALID (tanpa teks di luar JSON):
Kembalikan SATU objek JSON dengan struktur persis berikut:
{
  "isMismatch": false,
  "mismatchReason": "",
  "role": "Satpam/GM | Teller | Customer Service | Universal Banker",
  "guideFile": "Nama file & sheet/halaman acuan",
  "slaStatus": "LULUS SLA / MELEBIHI SLA (durasi / batas maksimal)",
  "technicalStatus": "Ringkasan gestur wajib, full-body, eye contact, tanpa cut/membaca skrip",
  "transcript": [
    { "time": "MM:SS", "role": "Peran", "text": "(Catatan gestur jika ada) \"Dialog\"" }
  ],
  "findings": [
    { "time": "MM:SS", "wrong": "Penjelasan singkat", "shouldBe": "Saran perbaikan sesuai skrip & sosok nasabah" }
  ],
  "whatsappLines": [
    "Nama Peserta / Cabang / Unit Kerja",
    "MM:SS - Inti kesalahan/perbaikan (to the point tanpa basa-basi)"
  ],
  "fullReport": "Ringkasan laporan lengkap evaluasi dalam Bahasa Indonesia"
}

ATURAN KHUSUS "whatsappLines":
- Baris pertama adalah Nama Peserta / Cabang / Unit Kerja.
- Baris berikutnya berisi poin temuan singkat format "MM:SS - Inti kesalahan/perbaikan".
- Jika tidak ada kesalahan sama sekali, isi baris kedua dengan: "Tidak ada revisi, sudah sesuai semua kriteria."
- DILARANG KERAS memasukkan masalah artikulasi, pelafalan, atau suara kurang jelas ke dalam "whatsappLines".`;

export const VOCAL_ISOLATION_INSTRUCTION = `

ATURAN TAMBAHAN FOKUS SUARA PESERTA (SARING SUARA ADZAN & KEBISINGAN LATAR):
- Abaikan Suara Latar & Adzan: Fokuskan pendengaran sepenuhnya hanya pada suara percakapan langsung antara petugas BRI (Satpam/Teller/CS/UB) dan nasabah yang ada di dalam layar. Abaikan sepenuhnya suara adzan, pengeras suara masjid, pengumuman ruangan, suara kendaraan, atau obrolan orang di luar kamera.
- Konfirmasi Visual Gerak Bibir (Lip-Sync): Apabila di detik tertentu suara adzan atau kebisingan terdengar cukup keras menutupi audio, perhatikan gerakan bibir, ekspresi wajah, dan gestur tangan peserta di video. Jika gerak bibir dan gestur peserta jelas menunjukkan ia tetap mengucapkan salam, menyebut nama/KTP, atau menjelaskan prosedur sesuai skrip dengan lancar, nyatakan dialog tersebut TERUCAP / SESUAI dan JANGAN PERNAH menandai sebagai kesalahan maupun menyuruh peserta mengulang video hanya karena tertutup suara adzan/latar.`;

export const SAMPLE_RESULT: EvaluationRecord = {
  id: 'sample-1',
  participantName: 'Siti Rahmawati — KC Jakarta Selatan',
  videoName: 'roleplay_teller_setor_tunai.mp4',
  createdAt: '5 Des 2026, 14:20',
  roleBadge: 'Teller',
  guideFile: 'Skrip_Teller.xlsx (Sheet: Setor Tunai)',
  slaStatus: 'LULUS SLA (02:18 / Maks 03:00)',
  technicalStatus: 'Gestur & Full-Body Sesuai • Tanpa Cut',
  whatsappLines: [
    'Siti Rahmawati — KC Jakarta Selatan',
    '02:05 - Belum menawarkan aktivasi/transaksi BRImo sebelum salam penutup kepada Ibu',
  ],
  transcript: [
    {
      time: '00:02',
      role: 'Teller',
      text: '(Berdiri, salam namaste) "Selamat pagi, BRI siap melayani sepenuh hati, ada yang bisa saya bantu?"',
    },
    {
      time: '00:07',
      role: 'Nasabah (Ibu)',
      text: '"Pagi Mbak, saya mau setor tunai ke tabungan."',
    },
    {
      time: '00:11',
      role: 'Teller',
      text: '"Baik Ibu, boleh saya terima uangnya dan buku tabungan beserta KTP aslinya?"',
    },
    {
      time: '00:45',
      role: 'Teller',
      text: '(Menghitung uang di depan nasabah) "Total uangnya lima juta rupiah ya Bu, sudah pas. Sebentar saya proses."',
    },
    {
      time: '01:38',
      role: 'Teller',
      text: '"Ibu Rina, transaksi setor tunai lima juta rupiah sudah berhasil. Ini bukti setor dan buku tabungannya."',
    },
    {
      time: '02:05',
      role: 'Teller',
      text: '(Langsung menutup layanan tanpa edukasi BRImo) "Terima kasih Ibu Rina, selamat beraktivitas."',
    },
  ],
  findings: [
    {
      time: '02:05',
      wrong:
        'Teller langsung menutup layanan tanpa menyampaikan edukasi atau penawaran transaksi digital BRImo sesuai alur penutup skrip Setor Tunai.',
      shouldBe:
        'Sebelum salam penutup, tawarkan singkat kepada Ibu: "Ibu Rina, untuk kemudahan cek mutasi dan transaksi lainnya, apakah sudah menggunakan aplikasi BRImo?"',
    },
  ],
};

export const DEFAULT_SAMPLE_GUIDES: GuideItem[] = [
  {
    id: 'g1',
    name: 'Skrip_Teller.xlsx',
    type: 'excel',
    meta: '4 sheet',
    text: '[FILE: Skrip_Teller.xlsx | SHEET: Setor Tunai]\nGreeting, Verifikasi KTP/Buku Tabungan, Hitung Uang, Proses Sistem, Edukasi BRImo, Salam Penutup.',
  },
  {
    id: 'g2',
    name: 'Skrip_CS.xlsx',
    type: 'excel',
    meta: '3 sheet',
    text: '[FILE: Skrip_CS.xlsx | SHEET: Pembukaan Rekening]\nGreeting, Identifikasi Kebutuhan, Verifikasi IKD/KTP, Edukasi Produk & BRImo.',
  },
  {
    id: 'g3',
    name: 'Aturan_SLA.pdf',
    type: 'pdf',
    meta: '2 halaman',
    text: '[FILE: Aturan_SLA.pdf | HALAMAN: 1]\nStandar SLA Teller maks 3 menit. Wajib berdiri, namaste, eye contact, tanpa membaca skrip.',
  },
];

export async function parseExcelFile(file: File): Promise<GuideItem> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetTexts: string[] = [];
  workbook.SheetNames.forEach((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    const nonEmptyRows = rows
      .map((r) => r.map((cell) => String(cell ?? '').trim()).filter(Boolean).join(' | '))
      .filter(Boolean);
    if (nonEmptyRows.length > 0) {
      sheetTexts.push(`[FILE: ${file.name} | SHEET: ${sheetName}]\n${nonEmptyRows.join('\n')}`);
    }
  });
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    type: 'excel',
    meta: `${workbook.SheetNames.length} sheet`,
    text: sheetTexts.join('\n\n') || `[FILE: ${file.name}] (Kosong)`,
  };
}

export async function parsePdfFile(file: File): Promise<GuideItem> {
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const pageTexts: string[] = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (strings) {
      pageTexts.push(`[FILE: ${file.name} | HALAMAN: ${pageNum}]\n${strings}`);
    }
  }
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    type: 'pdf',
    meta: `${pdf.numPages} halaman`,
    text: pageTexts.join('\n\n') || `[FILE: ${file.name}] (Kosong)`,
  };
}

export async function parseDocxFile(file: File): Promise<GuideItem> {
  const buffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buffer });
  const rawText = (result.value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  const wordCount = rawText ? rawText.split(/\s+/).length : 0;
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    type: 'docx',
    meta: `${wordCount} kata`,
    text: rawText ? `[FILE: ${file.name} | DOCX]\n${rawText}` : `[FILE: ${file.name}] (Kosong)`,
  };
}

export interface UploadedGeminiFile {
  name: string;
  uri: string;
  mimeType?: string;
  state: string;
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function uploadVideoResumable(
  file: File,
  apiKey: string,
  onProgress: (pct: number) => void,
  onStatus: (status: string) => void,
  signal?: AbortSignal
): Promise<UploadedGeminiFile> {
  const mimeType = file.type || 'video/mp4';
  onStatus('Mengunggah Video...');
  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      signal,
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(file.size),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: file.name } }),
    }
  );
  if (!startRes.ok) {
    throw new Error(`Gagal memulai upload Gemini (${startRes.status}). Periksa API Key Anda.`);
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url') || startRes.headers.get('X-Goog-Upload-URL');
  if (!uploadUrl) {
    throw new Error('Header X-Goog-Upload-URL tidak ditemukan.');
  }

  const fileInfo = await new Promise<UploadedGeminiFile>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('POST', uploadUrl, true);
    xhr.setRequestHeader('X-Goog-Upload-Offset', '0');
    xhr.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
    };
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        const parsed = JSON.parse(xhr.responseText);
        resolve(parsed.file || parsed);
      } else {
        reject(new Error(`Upload video gagal (${xhr.status}).`));
      }
    };
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Koneksi terputus saat mengunggah video.'));
    };
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    xhr.send(file);
  });

  let currentFile = fileInfo;
  let attempts = 0;
  while (currentFile.state !== 'ACTIVE') {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (currentFile.state === 'FAILED') throw new Error('Pemrosesan video di Gemini gagal.');
    if (++attempts > 60) throw new Error('Waktu tunggu pemrosesan video habis.');
    onStatus('Memproses Video di Gemini...');
    await abortableDelay(3000, signal);
    const pollRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${currentFile.name}?key=${encodeURIComponent(apiKey)}`,
      { signal }
    );
    if (!pollRes.ok) throw new Error('Gagal memeriksa status video.');
    currentFile = await pollRes.json();
  }
  onStatus('Menganalisis Video...');
  return currentFile;
}

export async function deleteGeminiFile(fileName: string, apiKey: string): Promise<void> {
  if (!fileName || !apiKey) return;
  try {
    await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
      { method: 'DELETE' }
    );
  } catch {
    // Abaikan error hapus file sementara di latar belakang
  }
}

export function getModelFallbackChain(selectedModel: string): string[] {
  const ordered = FREE_GEMINI_MODELS.map((m) => m.id);
  const startIdx = ordered.indexOf(selectedModel);
  if (startIdx === -1) return ordered;
  return ordered.slice(startIdx);
}

export function buildBoundedGuidesText(guides: GuideItem[]): string {
  const combined = guides.map((g) => g.text).join('\n\n====================\n\n');
  if (combined.length <= MAX_GUIDE_CHARS) return combined;
  return `${combined.slice(0, MAX_GUIDE_CHARS)}\n\n[...sebagian teks panduan dipotong otomatis pada batas 30.000 karakter untuk menghemat token]`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const rounded = Math.round(seconds);
  const mins = String(Math.floor(rounded / 60)).padStart(2, '0');
  const secs = String(rounded % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function getVideoDurationSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';

    let settled = false;
    const finish = (dur: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(dur);
    };

    const timer = window.setTimeout(() => finish(null), 5000);
    video.onloadedmetadata = () => {
      const d = video.duration;
      finish(Number.isFinite(d) && d > 0 ? d : null);
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

export function resolveInitialModel(selectedModel: string, durationSeconds: number | null): string {
  if (selectedModel !== 'auto') return selectedModel;
  if (durationSeconds === null) return 'gemini-3.8-flash';
  if (durationSeconds < 120) return 'gemini-3.5-flash-lite';
  if (durationSeconds <= 360) return 'gemini-3.8-flash';
  return 'gemini-4-hydrogen';
}

export function formatModelRouteBadge(
  selectedMode: string,
  usedModel: string,
  didFallback: boolean
): string {
  const short = FREE_GEMINI_MODELS.find((m) => m.id === usedModel)?.shortLabel || usedModel;
  if (selectedMode === 'auto') {
    return didFallback ? `Auto -> Fallback ${short}` : `Auto -> ${short}`;
  }
  return didFallback ? `Fallback -> ${short}` : short;
}

export async function generateEvaluationWithFallback(params: {
  selectedModel: string;
  initialModel: string;
  apiKey: string;
  uploadedFile: UploadedGeminiFile;
  fallbackMimeType: string;
  userPrompt: string;
  isolateVoice?: boolean;
  onStatus: (status: string) => void;
  onFallback?: (modelId: string) => void;
  signal?: AbortSignal;
}): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    initialModel,
    apiKey,
    uploadedFile,
    fallbackMimeType,
    userPrompt,
    isolateVoice,
    onStatus,
    onFallback,
    signal,
  } = params;
  const systemText = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;
  const chain = getModelFallbackChain(initialModel);
  let lastErrorMessage = '';

  const callModel = (modelId: string) =>
    fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelId
      )}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  fileData: {
                    mimeType: uploadedFile.mimeType || fallbackMimeType || 'video/mp4',
                    fileUri: uploadedFile.uri,
                  },
                },
                { text: userPrompt },
              ],
            },
          ],
          generationConfig: {
            mediaResolution: 'MEDIA_RESOLUTION_LOW',
            responseMimeType: 'application/json',
          },
        }),
      }
    );

  for (let i = 0; i < chain.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const modelId = chain[i];
    const modelLabel = FREE_GEMINI_MODELS.find((m) => m.id === modelId)?.label || modelId;
    const isFallbackStep = i > 0;

    if (isFallbackStep) {
      onFallback?.(modelId);
      onStatus(`Fallback ke ${modelLabel}...`);
    } else {
      onStatus(`Menganalisis (${modelLabel})...`);
    }

    let response = await callModel(modelId);

    if (response.ok) {
      const data = await response.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || '').join('\n') || '';
      if (!rawText) throw new Error('Gemini tidak mengembalikan teks evaluasi.');
      return { rawText, usedModel: modelId, didFallback: isFallbackStep };
    }

    const status = response.status;
    if (status === 400 || status === 401 || status === 403) {
      throw new Error(
        `API Key tidak valid atau akses ditolak (Error ${status}). Periksa Gemini API Key Anda di Pengaturan.`
      );
    }

    if (status === 429 || status === 503) {
      lastErrorMessage = `Model ${modelLabel} sedang sibuk / kuota penuh (${status}).`;
      if (i < chain.length - 1) {
        continue;
      }

      // Sudah di tingkat paling bawah (gemini-3.5-flash-lite): tunggu cooldown 60 detik lalu coba 1x
      for (let sec = 60; sec > 0; sec--) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        onStatus(`Kuota penuh (429), cooldown ${sec} dtk...`);
        await abortableDelay(1000, signal);
      }

      onStatus(`Mencoba ulang ${modelLabel}...`);
      response = await callModel(modelId);
      if (response.ok) {
        const data = await response.json();
        const rawText =
          data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || '').join('\n') || '';
        if (!rawText) throw new Error('Gemini tidak mengembalikan teks evaluasi.');
        return { rawText, usedModel: modelId, didFallback: true };
      }

      throw new Error(
        'Semua model AI masih sibuk / batas kuota tercapai (429) setelah cooldown 60 detik. Silakan coba beberapa saat lagi.'
      );
    }

    const errBody = await response.text().catch(() => '');
    throw new Error(`Gemini API Error (${status})${errBody ? `: ${errBody.slice(0, 140)}` : ''}`);
  }

  throw new Error(lastErrorMessage || 'Gagal mengevaluasi video.');
}

export function cleanWhatsAppText(lines: string[]): string {
  return (lines || [])
    .join('\n')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/```/g, '')
    .trim();
}

interface GeminiEvalJson {
  isMismatch?: boolean;
  mismatchReason?: string;
  role?: string;
  guideFile?: string;
  slaStatus?: string;
  technicalStatus?: string;
  transcript?: Array<{ time?: string; role?: string; text?: string }>;
  findings?: Array<{ time?: string; wrong?: string; shouldBe?: string }>;
  whatsappLines?: string[];
  fullReport?: string;
}

function tryParseEvalJson(rawText: string): GeminiEvalJson | null {
  const cleaned = (rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as GeminiEvalJson) : null;
  } catch {
    return null;
  }
}

export function detectScriptMismatch(rawText: string): string | null {
  const json = tryParseEvalJson(rawText);
  if (json) {
    if (json.isMismatch) {
      return (
        (json.mismatchReason || '').trim() ||
        'Video tidak sesuai atau skenario tidak ditemukan di dalam file panduan yang diunggah.'
      );
    }
    return null;
  }

  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  const markerMatch = trimmed.match(/\[TIDAK_SESUAI_SKRIP\]\s*(?:Alasan\s*:\s*)?([\s\S]*)/i);
  if (markerMatch) {
    const reason = markerMatch[1].trim();
    return reason || 'Video tidak sesuai atau skenario tidak ditemukan di dalam file panduan yang diunggah.';
  }

  return null;
}

export function parseEvaluationMarkdown(
  rawText: string,
  fallbackParticipant: string,
  videoName: string,
  guides: GuideItem[],
  usedModel?: string
): EvaluationRecord {
  const createdAt = new Date().toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const json = tryParseEvalJson(rawText);
  if (json) {
    const transcript: TranscriptRow[] = Array.isArray(json.transcript)
      ? json.transcript
          .filter((r) => r && (r.text || r.role))
          .map((r) => ({
            time: String(r.time || '00:00').trim(),
            role: String(r.role || 'Pembicara').replace(/[*`]/g, '').trim(),
            text: String(r.text || '').replace(/^\*+\s*/, '').replace(/\s*\*+$/, '').trim(),
          }))
      : [];

    const findings: FindingItem[] = Array.isArray(json.findings)
      ? json.findings
          .filter((f) => f && (f.wrong || f.shouldBe))
          .map((f) => ({
            time: String(f.time || '00:00').trim(),
            wrong: String(f.wrong || '').trim(),
            shouldBe: String(f.shouldBe || '').trim(),
          }))
      : [];

    const rawWa = Array.isArray(json.whatsappLines) && json.whatsappLines.length > 0
      ? json.whatsappLines.map((l) => String(l))
      : [fallbackParticipant, 'Tidak ada revisi, sudah sesuai semua kriteria.'];
    const waLines = cleanWhatsAppText(rawWa)
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean);

    const modelLabel = usedModel
      ? FREE_GEMINI_MODELS.find((m) => m.id === usedModel)?.label || usedModel
      : '';
    const techBase = (json.technicalStatus || '').trim() || 'MEDIA_RESOLUTION_LOW';

    return {
      id: Date.now().toString(),
      participantName: fallbackParticipant,
      videoName,
      createdAt,
      roleBadge: (json.role || '').trim() || 'Hasil Evaluasi AI',
      guideFile: (json.guideFile || '').trim() || guides.map((g) => g.name).join(', '),
      slaStatus: (json.slaStatus || '').trim() || 'Evaluasi Selesai',
      technicalStatus: modelLabel ? `${techBase} • ${modelLabel}` : techBase,
      whatsappLines: waLines,
      transcript: transcript.length > 0 ? transcript : undefined,
      findings: findings.length > 0 ? findings : undefined,
      rawMarkdown: (json.fullReport || '').trim() || rawText,
    };
  }
  const waMatch = rawText.match(/###\s*4\.[\s\S]*?```(?:[a-zA-Z0-9_-]+)?\n?([\s\S]*?)```/i);
  let waRaw = waMatch ? waMatch[1] : '';
  if (!waRaw) {
    const sec4Fallback = rawText.match(/###\s*4\.[^\n]*\n([\s\S]*)$/i);
    waRaw = sec4Fallback ? sec4Fallback[1] : `${fallbackParticipant}\nTidak ada revisi, sudah sesuai semua kriteria.`;
  }
  const waLines = cleanWhatsAppText([waRaw])
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean);

  const sec1Match = rawText.match(/###\s*1\.[\s\S]*?(?=###\s*2\.|$)/i);
  const sec1 = sec1Match ? sec1Match[0] : '';
  const roleMatch = sec1.match(/Peran\s*:\s*(.+)/i);
  const guideMatch = sec1.match(/File Panduan(?: Acuan)?\s*:\s*(.+)/i);
  const slaMatch = sec1.match(/Status SLA\s*:\s*(.+)/i);
  const techMatch = sec1.match(/Kepatuhan Teknis\s*:\s*(.+)/i);

  const sec2Match = rawText.match(/###\s*2\.[\s\S]*?(?=###\s*3\.|$)/i);
  const transcript: TranscriptRow[] = [];
  if (sec2Match) {
    const lines = sec2Match[0].split('\n');
    for (const line of lines) {
      const m = line.match(/^\s*[-*]?\s*`?\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?`?\s*([^:]+):\s*(.+)$/);
      if (m) {
        const cleanRole = m[2].replace(/[*`]/g, '').trim();
        const cleanText = m[3]
          .replace(/^\*+\s*/, '')
          .replace(/\s*\*+$/, '')
          .trim();
        transcript.push({ time: m[1].trim(), role: cleanRole, text: cleanText });
      }
    }
  }

  const sec3Match = rawText.match(/###\s*3\.[\s\S]*?(?=###\s*4\.|$)/i);
  const findings: FindingItem[] = [];
  if (sec3Match) {
    const blocks = sec3Match[0].split(/(?=[-*\s]*Timestamp\s*:)/i);
    for (const block of blocks) {
      const tMatch = block.match(/Timestamp\s*:\s*`?(\d{1,2}:\d{2}(?::\d{2})?)`?/i);
      const wrongMatch = block.match(/Salah karena apa\s*:\s*([\s\S]*?)(?=[-*\s]*Seharusnya apa\s*:|$)/i);
      const shouldMatch = block.match(/Seharusnya apa\s*:\s*([\s\S]*?)$/i);
      if (tMatch && (wrongMatch || shouldMatch)) {
        findings.push({
          time: tMatch[1].trim(),
          wrong: (wrongMatch?.[1] || '').replace(/\n+/g, ' ').trim(),
          shouldBe: (shouldMatch?.[1] || '').replace(/\n+/g, ' ').trim(),
        });
      }
    }
  }

  return {
    id: Date.now().toString(),
    participantName: fallbackParticipant,
    videoName,
    createdAt: new Date().toLocaleString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    roleBadge: roleMatch ? roleMatch[1].replace(/[*`]/g, '').trim() : 'Hasil Gemini 2.5 Flash',
    guideFile: guideMatch
      ? guideMatch[1].replace(/[*`]/g, '').trim()
      : guides.map((g) => g.name).join(', '),
    slaStatus: slaMatch ? slaMatch[1].replace(/[*`]/g, '').trim() : 'Evaluasi Selesai',
    technicalStatus: techMatch ? techMatch[1].replace(/[*`]/g, '').trim() : 'MEDIA_RESOLUTION_LOW',
    whatsappLines: waLines,
    transcript: transcript.length > 0 ? transcript : undefined,
    findings: findings.length > 0 ? findings : undefined,
    rawMarkdown: rawText,
  };
}
