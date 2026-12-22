/**
 * Orkestrator evaluasi roleplay BRI di sisi klien: helper storage/konfigurasi API key,
 * parser panduan (Excel/PDF/DOCX/gambar), unggah video Gemini (server/direct BYOK), dan alur penilaian.
 * Pipeline 6 tahap ringan: Stage 1 checklist skrip -> Stage 2 unggah video & audio -> Stage 3-4 observasi
 * visual/gerakan -> Stage 5 transkripsi audio-only (Gemini audio-only) -> Stage 6 cross-check
 * 1 panggilan teks-only (tanpa kirim ulang video) & post-validasi.
 */

import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import {
  FREE_GEMINI_MODELS,
  getModelFallbackChain,
  GuideItem,
  safeRemoveItem,
  safeGetItem,
  safeSetItem,
  STORAGE_KEYS,
  StoredGuidesPayload,
  SYSTEM_INSTRUCTION_V6,
  VOCAL_ISOLATION_INSTRUCTION,
  PASS2_RESPONSE_SCHEMA,
  buildPass2AuditPrompt,
  buildSinglePassAuditPrompt,
  buildVisualMovementPrompt,
  buildAudioTranscriptPrompt,
  buildBoundedGuidesText,
  buildGuideImageParts,
  buildTargetedReverifyPrompt,
  classifyGuideAuditMode,
  extractScriptKeywords,
  formatDuration,
  GUIDE_IMAGE_MIME_TYPES,
  maskApiKeyValues,
  parseGeminiApiKeys,
  postValidateEvaluationResult,
  tryParseEvalJson,
  type AuditMode,
  type GeminiEvalJson,
  type GuideImageMimeType,
  type ReverifyRange,
} from './evaluatorCore';
import {
  decodeVideoAudioBuffer,
  detectIsNoisyAudio,
  extractAudioBlobFromVideo,
  preprocessVideoVocalFilter,
} from './audioFilter';

const decodedAudioCache = new WeakMap<File, Promise<AudioBuffer>>();
const fullWav16kCache = new WeakMap<File, Promise<Blob>>();

/**
 * Catat durasi tahap evaluasi ke console (`[EvalTimer]`) untuk profiling pipeline.
 * @param stageName Nama tahap; startedAtMs timestamp mulai dalam milidetik.
 */
function logEvalTimer(stageName: string, startedAtMs: number): void {
  const seconds = ((Date.now() - startedAtMs) / 1000).toFixed(1);
  console.log(`[EvalTimer] ${stageName}: ${seconds}s`);
}

/**
 * Decode audio dari File video sekali saja per file (cache WeakMap).
 * @returns Promise<AudioBuffer>; cache dihapus bila decode gagal agar bisa dicoba ulang.
 */
function getCachedDecodedAudioBuffer(file: File): Promise<AudioBuffer> {
  const cached = decodedAudioCache.get(file);
  if (cached) return cached;
  const promise = decodeVideoAudioBuffer(file).catch((err) => {
    decodedAudioCache.delete(file);
    throw err;
  });
  decodedAudioCache.set(file, promise);
  return promise;
}

/**
 * Ekstrak WAV 16 kHz mono dari File video dan cache hasilnya per file (Stage 2/5).
 * @returns Promise<Blob> WAV; cache dihapus bila ekstraksi gagal.
 */
function getCachedFullWav16kBlob(file: File): Promise<Blob> {
  const cached = fullWav16kCache.get(file);
  if (cached) return cached;
  const promise = getCachedDecodedAudioBuffer(file)
    .then((decoded) => extractAudioBlobFromVideo(decoded))
    .catch((err) => {
      fullWav16kCache.delete(file);
      throw err;
    });
  fullWav16kCache.set(file, promise);
  return promise;
}
import { extractVideoVisionTelemetry } from './visionTelemetry';
import { getLearningContextForPrompt } from './learningStore';

export * from './evaluatorCore';

const HELIUM_MODEL_ID = 'gemini-helium';
const HELIUM_DISPLAY_LABEL = 'Gemini Helium';
const LEGACY_GEMINI_FALLBACK_IDS = [
  'gemini-4-hydrogen',
  'gemini-4-hydrogen-fast',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
] as const;

/** Rantai fallback Otomatis: Helium -> Hydrogen -> 3.8 Flash -> 3.6 Flash. */
const AUTO_FALLBACK_CHAIN = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
] as const;

function getDirectFallbackChain(initialModel: string): string[] {
  if (initialModel === 'auto' || initialModel === HELIUM_MODEL_ID) {
    return [...AUTO_FALLBACK_CHAIN];
  }
  const legacy = getModelFallbackChain(initialModel);
  const base = legacy.length > 0 ? legacy : [...LEGACY_GEMINI_FALLBACK_IDS];
  return base.filter((id) => id !== 'gemini-4-hydrogen-fast');
}

/**
 * Ambil label tampilan model direct dari ID model (mis. Gemini Helium).
 * Fallback ke ID model itu sendiri bila tidak ditemukan di daftar.
 */
function getDirectModelLabel(modelId: string): string {
  if (modelId === HELIUM_MODEL_ID) return HELIUM_DISPLAY_LABEL;
  return FREE_GEMINI_MODELS.find((m) => m.id === modelId)?.label || modelId;
}

/** Callback progres 7 tahap pipeline direct: stage 1..7, label tahap, detail live. */
export type StageProgressCallback = (
  stage: 1 | 2 | 3 | 4 | 5 | 6 | 7,
  label: string,
  detail: string
) => void;

/**
 * Baca Gemini API key pengguna dari localStorage dengan urutan key baru -> lama -> legacy.
 * @returns String key ter-trim atau '' bila belum ada.
 */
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

/** Semua key tersimpan (Settings boleh berisi banyak key, satu per baris/koma). */
export function getCustomStoredApiKeys(): string[] {
  return parseGeminiApiKeys(getCustomStoredApiKey());
}

/**
 * Simpan daftar Gemini API key (satu per baris) dan matikan mode key server default.
 * Bila input kosong, hapus semua key tersimpan (termasuk legacy).
 */
export function saveCustomStoredApiKey(key: string): void {
  const normalized = parseGeminiApiKeys(key).join('\n');
  if (normalized) {
    safeSetItem(STORAGE_KEYS.CUSTOM_API_KEY, normalized);
    safeRemoveItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY);
  } else {
    safeRemoveItem(STORAGE_KEYS.CUSTOM_API_KEY);
    safeRemoveItem(STORAGE_KEYS.API_KEY);
    safeRemoveItem(STORAGE_KEYS.LEGACY_API_KEY);
  }
}

/**
 * Samarkan semua API key Gemini (plus extraSecrets) dalam teks bebas.
 * @returns Teks yang aman ditampilkan atau dicatat ke log.
 */
export function maskApiKeysInText(text: string, extraSecrets: Iterable<string> = []): string {
  return maskApiKeyValues(text, [
    ...getCustomStoredApiKeys(),
    ...extraSecrets,
  ]);
}

const KEY_STATUS_STORAGE_KEY = 'gemini_key_statuses_v1';

export type GeminiKeyStatusValue = 'ready' | 'rate_limited' | 'invalid';

export interface GeminiKeyStatusRecord {
  maskedKey: string;
  status: GeminiKeyStatusValue;
  lastErrorAt: number | null;
  todayCount: number;
  day: string;
}

/**
 * Buat versi ter-mask dari API key (awal 6 + akhir 4 karakter; key pendek -> '***').
 */
function maskGeminiKey(key: string): string {
  const t = key.trim();
  if (t.length <= 10) return '***';
  return `${t.slice(0, 6)}...${t.slice(-4)}`;
}

/**
 * Hitung hash FNV-1a 32-bit dari API key sebagai ID status tanpa menyimpan key mentah.
 */
function hashGeminiKey(key: string): string {
  let h = 0x811c9dc5;
  const t = key.trim();
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Kunci tanggal lokal hari ini (`YYYY-MM-DD`) untuk reset hitungan kuota/status key harian.
 */
function todayDayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Baca peta status per-key Gemini dari localStorage.
 * @returns Objek status atau {} bila kosong/rusak.
 */
function readKeyStatusMap(): Record<string, GeminiKeyStatusRecord> {
  const raw = safeGetItem(KEY_STATUS_STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, GeminiKeyStatusRecord>) : {};
  } catch {
    return {};
  }
}

/**
 * Kirim event browser `gemini-key-status-updated` agar UI status key menyegarkan diri.
 */
function notifyKeyStatusUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gemini-key-status-updated'));
  }
}

/**
 * Simpan peta status key ke localStorage lalu beri tahu listener UI.
 */
function writeKeyStatusMap(map: Record<string, GeminiKeyStatusRecord>): void {
  safeSetItem(KEY_STATUS_STORAGE_KEY, JSON.stringify(map));
  notifyKeyStatusUpdated();
}

/**
 * Catat pemakaian sukses API key Gemini: status 'ready' dan tambah hitungan hari ini.
 */
function recordGeminiKeySuccess(apiKey: string): void {
  const trimmed = apiKey.trim();
  if (!trimmed) return;
  const id = hashGeminiKey(trimmed);
  const today = todayDayKey();
  const map = readKeyStatusMap();
  const prev = map[id];
  const prevCount = prev && prev.day === today ? prev.todayCount : 0;
  map[id] = {
    maskedKey: maskGeminiKey(trimmed),
    status: 'ready',
    lastErrorAt: prev?.lastErrorAt ?? null,
    todayCount: prevCount + 1,
    day: today,
  };
  writeKeyStatusMap(map);
}

/**
 * Catat kegagalan API key Gemini: 401/403 -> 'invalid', 429/kuota harian -> 'rate_limited'.
 * Error lain diabaikan agar status key tidak berubah.
 */
function recordGeminiKeyError(apiKey: string, errStatus?: number, rawErr?: unknown): void {
  const trimmed = apiKey.trim();
  if (!trimmed) return;
  const isInvalid = errStatus === 401 || errStatus === 403;
  const isQuota = errStatus === 429 || (rawErr !== undefined && isDailyQuotaError(rawErr));
  if (!isInvalid && !isQuota) return;
  const id = hashGeminiKey(trimmed);
  const today = todayDayKey();
  const map = readKeyStatusMap();
  const prev = map[id];
  map[id] = {
    maskedKey: maskGeminiKey(trimmed),
    status: isInvalid ? 'invalid' : 'rate_limited',
    lastErrorAt: Date.now(),
    todayCount: prev && prev.day === today ? prev.todayCount : 0,
    day: today,
  };
  writeKeyStatusMap(map);
}

/** Membaca status lokal per-key (key mentah selalu di-mask; todayCount otomatis reset harian). */
export function getGeminiKeyStatuses(
  keys: string[] = getCustomStoredApiKeys()
): GeminiKeyStatusRecord[] {
  const today = todayDayKey();
  const map = readKeyStatusMap();
  return keys
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => {
      const entry = map[hashGeminiKey(k)];
      if (!entry) {
        return {
          maskedKey: maskGeminiKey(k),
          status: 'ready' as const,
          lastErrorAt: null,
          todayCount: 0,
          day: today,
        };
      }
      return {
        maskedKey: maskGeminiKey(k),
        status: entry.status,
        lastErrorAt: entry.lastErrorAt ?? null,
        todayCount: entry.day === today ? entry.todayCount : 0,
        day: today,
      };
    });
}

/** Reset status lokal per-key (semua key jika argumen dikosongkan). */
export function resetGeminiKeyStatuses(keys?: string[]): void {
  if (!keys || keys.length === 0) {
    safeRemoveItem(KEY_STATUS_STORAGE_KEY);
    notifyKeyStatusUpdated();
    return;
  }
  const map = readKeyStatusMap();
  for (const k of keys) {
    const trimmed = k.trim();
    if (trimmed) delete map[hashGeminiKey(trimmed)];
  }
  writeKeyStatusMap(map);
}

/**
 * Cek apakah pengguna memilih memakai Gemini key default server (bukan key pribadi).
 */
export function getUseServerDefaultKey(): boolean {
  return safeGetItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY) === '1';
}

/**
 * Aktifkan/nonaktifkan mode pemakaian Gemini key default server di localStorage.
 */
export function setUseServerDefaultKey(enabled: boolean): void {
  if (enabled) {
    safeSetItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY, '1');
  } else {
    safeRemoveItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY);
  }
}

/**
 * Bangun header `x-gemini-api-key` dari key pribadi pertama (kosong bila tanpa key).
 * Dipakai untuk request ke route server internal.
 */
function getApiKeyHeaders(): Record<string, string> {
  const key = getCustomStoredApiKeys()[0] || '';
  return key ? { 'x-gemini-api-key': key } : {};
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const IDB_NAME = 'bri_roleplay_evaluator_db';
const IDB_STORE = 'weekly_guides';
const IDB_KEY = 'current_week';

/**
 * Buka database IndexedDB `bri_roleplay_evaluator_db` dan buat object store panduan bila belum ada.
 * @returns Promise<IDBDatabase>; reject bila IndexedDB tidak tersedia/gagal dibuka.
 */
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

/**
 * Muat panduan mingguan dari IndexedDB (key 'current_week'), fallback ke localStorage.
 * @returns StoredGuidesPayload atau null bila belum ada data tersimpan.
 */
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

/**
 * Simpan panduan mingguan (weekId + guides) ke IndexedDB dan localStorage.
 * Kegagalan IndexedDB otomatis difallback ke localStorage.
 */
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
    safeSetItem(STORAGE_KEYS.GUIDES, JSON.stringify(payload.guides));
  }
  safeSetItem(STORAGE_KEYS.GUIDES, JSON.stringify(payload.guides));
}

/**
 * Kosongkan panduan tersimpan dan set weekId baru di localStorage/IndexedDB.
 * Kegagalan IndexedDB diabaikan (best-effort).
 */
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
 * Baca file Excel menjadi GuideItem berisi teks per sheet (baris digabung dengan ' | ').
 * @returns GuideItem tipe 'excel'; bila kosong diberi penanda (Kosong).
 */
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

/**
 * Baca file PDF menjadi GuideItem berisi teks per halaman memakai pdf.js.
 * @returns GuideItem tipe 'pdf' dengan meta jumlah halaman.
 */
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

/**
 * Baca file DOCX menjadi GuideItem teks mentah memakai mammoth.
 * @returns GuideItem tipe 'docx' dengan meta jumlah kata.
 */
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

/** Panduan gambar (foto checklist): baca sebagai base64 untuk inlineData Stage 6; format lain ditolak. */
export async function parseImageFile(file: File): Promise<GuideItem> {
  const byType = (file.type || '').toLowerCase();
  const lowerName = file.name.toLowerCase();
  const mimeType = (GUIDE_IMAGE_MIME_TYPES as readonly string[]).includes(byType)
    ? (byType as GuideImageMimeType)
    : lowerName.endsWith('.png')
      ? 'image/png'
      : lowerName.endsWith('.webp')
        ? 'image/webp'
        : lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')
          ? 'image/jpeg'
          : '';
  if (!mimeType) {
    throw new Error(`Format gambar panduan tidak didukung: ${file.name} (gunakan .jpg/.jpeg, .png, atau .webp)`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    type: 'image',
    meta: mimeType,
    text: `[FILE: ${file.name} | GAMBAR ${mimeType}]`,
    image: { mimeType: mimeType as GuideImageMimeType, data: btoa(binary) },
  };
}

/**
 * Tunggu selama `ms` milidetik yang bisa dibatalkan lewat AbortSignal.
 * Reject dengan DOMException 'AbortError' bila sinyal sudah/terbatal.
 */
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

/**
 * Baca durasi video (detik) lewat metadata elemen video, timeout 5 detik.
 * @returns Durasi positif atau null bila gagal/tidak tersedia (Stage 1-2).
 */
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

export interface UploadedGeminiFile {
  name: string;
  uri?: string;
  mimeType?: string;
  state?: string;
}

/**
 * Hasil prefetch single-slot untuk video antrean berikutnya: file sudah difilter
 * (bila isolateVoice) dan sudah diunggah lebih awal saat video sebelumnya dianalisis.
 */
export interface PrefetchedVideoUpload {
  sourceFile: File;
  filteredFile: File;
  durationSeconds: number | null;
  initialFile?: UploadedGeminiFile;
  uploadedFileName?: string;
  directApiKey?: string;
  consumed?: boolean;
}

class AnalyzeHttpError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const BACKOFF_DELAYS_SEC = [2, 5] as const;

const rejectedApiFeatures = new Set<string>();

/**
 * Ambil status HTTP dari AnalyzeHttpError atau pola angka status di pesan error.
 * @returns Status numerik atau undefined bila tidak terdeteksi.
 */
function getAnalyzeErrorStatus(err: unknown): number | undefined {
  if (err instanceof AnalyzeHttpError && typeof err.status === 'number') {
    return err.status;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const match = msg.match(/\b(400|401|402|403|408|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

/**
 * Deteksi apakah pesan error menandakan kuota harian Gemini habis (RPD/free-models-per-day).
 */
function isDailyQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /free-models-per-day|daily|per[\s_-]*day|rpd|day[\s_-]*limit|limit harian/i.test(msg);
}

/**
 * Menjalankan permintaan analisis dengan retry exponential backoff (2s, 5s)
 * maksimal 2x pada model yang sama saat terjadi error HTTP 500 cepat (<20 dtk).
 * Pada 503 langsung rotasi ke model berikutnya (0 retry pada model yang sama,
 * seperti rotateImmediatelyOn429) karena model yang overloaded tidak membaik dengan retry singkat.
 * Pada 429 langsung rotasi bila rotateImmediatelyOn429, attempt >= 1, atau durasi >= 15 dtk.
 */
async function executeWithModelBackoffRetry(params: {
  attemptFn: () => Promise<string>;
  modelLabel: string;
  onStatus: (status: string) => void;
  onStageProgress?: StageProgressCallback;
  stage?: { n: 1 | 2 | 3 | 4 | 5 | 6 | 7; label: string };
  signal?: AbortSignal;
  rotateImmediatelyOn429?: boolean;
}): Promise<string> {
  const { attemptFn, modelLabel, onStatus, onStageProgress, stage, signal, rotateImmediatelyOn429 } = params;
  const emitRetryStatus = (msg: string) => {
    onStatus(msg);
    if (stage) onStageProgress?.(stage.n, stage.label, msg);
  };

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const attemptStartedAt = Date.now();
    try {
      return await attemptFn();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;

      const elapsedMs = Date.now() - attemptStartedAt;
      const status = getAnalyzeErrorStatus(err);
      if (
        status === 400 ||
        status === 401 ||
        status === 402 ||
        status === 403 ||
        isDailyQuotaError(err)
      ) {
        throw err;
      }

      if (status === 429) {
        if (rotateImmediatelyOn429 || attempt >= 1 || elapsedMs >= 15_000) {
          throw err;
        }
        for (let sec = 2; sec >= 1; sec--) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          emitRetryStatus(`Kuota penuh (429), coba ulang singkat dalam ${sec} dtk...`);
          await abortableDelay(1000, signal);
        }
        emitRetryStatus(`Mencoba ulang ${modelLabel}...`);
        continue;
      }

      // 503 = model overloaded: rotasi langsung ke model berikutnya, jangan retry pada model sama.
      if (status === 503) {
        throw err;
      }

      if (
        status === 500 &&
        elapsedMs < 20_000 &&
        attempt < BACKOFF_DELAYS_SEC.length
      ) {
        const waitSec = BACKOFF_DELAYS_SEC[attempt];
        const reason = 'Gangguan server (500)';

        for (let sec = waitSec; sec >= 1; sec--) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          emitRetryStatus(`${reason}, coba ulang ${attempt + 1}/${BACKOFF_DELAYS_SEC.length} dalam ${sec} dtk...`);
          await abortableDelay(1000, signal);
        }
        emitRetryStatus(`Mencoba ulang ${modelLabel} (${attempt + 1}/${BACKOFF_DELAYS_SEC.length})...`);
        continue;
      }

      throw err;
    }
  }
}

/**
 * Tentukan apakah error klien layak di-retry/fallback model (408/429/5xx, timeout, jaringan,
 * truncated_json, empty_response).
 */
function isRetryableClientError(err: unknown): boolean {
  const status = getAnalyzeErrorStatus(err);
  const code = err instanceof AnalyzeHttpError ? err.code : undefined;
  if (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return true;
  }
  if (code === 'truncated_json' || code === 'empty_response') {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('deadline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('econnreset') ||
    msg.includes('resource_exhausted') ||
    msg.includes('unavailable') ||
    msg.includes('truncated_json') ||
    msg.includes('empty_response')
  );
}

/**
 * Stage 2 (mode server): unggah video via /api/evaluate/upload-init lalu upload-chunk per 8 MiB resumable.
 * @returns metadata file Gemini siap pakai; melempar Error bila inisialisasi/potongan gagal.
 */
async function uploadResumableToGemini(params: {
  file: File;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { file, onProgress, onStatus, signal } = params;

  const initRes = await fetch('/api/evaluate/upload-init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiKeyHeaders() },
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || 'video/mp4',
      totalSize: file.size,
    }),
    signal,
  });

  const initData = (await initRes.json().catch(() => ({}))) as {
    uploadUrl?: string;
    uploadToken?: string;
    chunkSize?: number;
    mimeType?: string;
    error?: string;
  };
  if (!initRes.ok || (!initData.uploadUrl && !initData.uploadToken)) {
    throw new Error(initData.error || `Gagal menyiapkan unggah bertahap (${initRes.status}).`);
  }

  const directUploadUrl = initData.uploadUrl;
  const uploadToken = initData.uploadToken || '';
  // Google Resumable Upload mewajibkan kelipatan persis 8 MiB (8.388.608 byte) untuk potongan non-final.
  const chunkSize = directUploadUrl
    ? 8 * 1024 * 1024
    : initData.chunkSize || 2 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

  let uploadedFile: UploadedGeminiFile | null = null;

  for (let index = 0; index < totalChunks; index++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const start = index * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const chunkBlob = file.slice(start, end);
    const isFinal = index === totalChunks - 1;

    onStatus(
      totalChunks > 1
        ? `Mengunggah Video (${index + 1}/${totalChunks})...`
        : 'Mengunggah Video...'
    );

    let chunkOk = false;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        if (directUploadUrl) {
          const uploadCommand = isFinal ? 'upload, finalize' : 'upload';
          const directRes = await fetch(directUploadUrl, {
            method: 'POST',
            headers: {
              'X-Goog-Upload-Command': uploadCommand,
              'X-Goog-Upload-Offset': String(start),
              'Content-Type': 'application/octet-stream',
            },
            body: chunkBlob,
            signal,
          });

          if (directRes.ok) {
            if (isFinal) {
              const payload = (await directRes.json().catch(() => ({}))) as {
                file?: UploadedGeminiFile;
              };
              if (!payload.file?.name) {
                throw new Error('Server Gemini tidak mengembalikan metadata file video.');
              }
              uploadedFile = {
                ...payload.file,
                mimeType: payload.file.mimeType || initData.mimeType || file.type || 'video/mp4',
              };
            }
            chunkOk = true;
            break;
          }

          const errText = await directRes.text().catch(() => '');
          lastErr = new Error(
            `Gagal mengirim potongan video ke Gemini (${directRes.status}): ${maskApiKeysInText(errText.slice(0, 140))}`
          );
          if (
            directRes.status >= 400 &&
            directRes.status < 500 &&
            directRes.status !== 408 &&
            directRes.status !== 429
          ) {
            break;
          }
        } else {
          const chunkRes = await fetch('/api/evaluate/upload-chunk', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Upload-Token': uploadToken,
              'X-Upload-Offset': String(start),
              'X-Upload-Final': isFinal ? '1' : '0',
              ...getApiKeyHeaders(),
            },
            body: chunkBlob,
            signal,
          });

          const chunkData = (await chunkRes.json().catch(() => ({}))) as {
            ok?: boolean;
            file?: UploadedGeminiFile;
            error?: string;
          };

          if (chunkRes.ok && chunkData.ok) {
            if (isFinal) {
              if (!chunkData.file?.name) {
                throw new Error('Server tidak mengembalikan metadata file video Gemini.');
              }
              uploadedFile = {
                ...chunkData.file,
                mimeType: chunkData.file.mimeType || initData.mimeType || file.type || 'video/mp4',
              };
            }
            chunkOk = true;
            break;
          }

          lastErr = new Error(
            chunkData.error || `Gagal unggah bagian ${index + 1} (${chunkRes.status}).`
          );
          if (
            chunkRes.status >= 400 &&
            chunkRes.status < 500 &&
            chunkRes.status !== 408 &&
            chunkRes.status !== 429
          ) {
            break;
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : '';
        lastErr =
          msg.toLowerCase().includes('failed to fetch') && directUploadUrl
            ? new Error(
                'Gagal mengirim video langsung ke Gemini (Failed to fetch / CORS). Masukkan Gemini API Key pribadi di menu Settings > Konfigurasi API Key agar upload berjalan langsung tanpa batas server.'
              )
            : err instanceof Error
              ? err
              : new Error('Koneksi terputus saat mengunggah video.');
      }
      await abortableDelay(800 * (attempt + 1), signal);
    }

    if (!chunkOk) {
      throw lastErr || new Error(`Gagal mengunggah video pada bagian ${index + 1}/${totalChunks}.`);
    }

    onProgress(Math.min(38, Math.round(((index + 1) / totalChunks) * 38)));
  }

  if (!uploadedFile) {
    throw new Error('Unggahan selesai tetapi metadata file Gemini tidak ditemukan.');
  }

  return uploadedFile;
}

/**
 * Stage 2 (mode server): polling /api/evaluate/file-status sampai file Gemini siap (bukan PROCESSING).
 * Timeout >200 percobaan (~10 menit) atau state FAILED -> melempar Error.
 */
async function waitForGeminiFileReady(params: {
  initialFile: UploadedGeminiFile;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { initialFile, onProgress, onStatus, signal } = params;
  let current = initialFile;
  let attempts = 0;

  while (current.state === 'PROCESSING' || !current.uri) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (++attempts > 200) {
      throw new Error('Waktu tunggu pemrosesan video di Gemini habis (>10 menit).');
    }
    onStatus('Memproses Video di Gemini...');
    onProgress(Math.min(85, 42 + Math.round(attempts * 0.5)));

    await abortableDelay(3000, signal);

    const statusRes = await fetch(
      `/api/evaluate/file-status?name=${encodeURIComponent(current.name)}`,
      { headers: { ...getApiKeyHeaders() }, signal }
    );
    const data = (await statusRes.json().catch(() => ({}))) as UploadedGeminiFile & {
      error?: string;
    };
    if (!statusRes.ok) {
      throw new Error(data.error || `Gagal memeriksa status video di Gemini (${statusRes.status}).`);
    }
    current = {
      name: data.name || current.name,
      uri: data.uri || current.uri,
      mimeType: data.mimeType || current.mimeType,
      state: data.state,
    };
    if (current.state === 'FAILED') {
      throw new Error(
        'Pemrosesan file video di server Gemini gagal. Coba kompres atau ekspor ulang ke .mp4.'
      );
    }
  }

  if (!current.uri) {
    throw new Error('URI file video Gemini tidak ditemukan.');
  }

  return current;
}

/**
 * Terapkan postValidateEvaluationResult pada rawText JSON (mode server maupun
 * direct) lalu serialisasi ulang. Bila teks bukan JSON valid, kembalikan apa
 * adanya agar jalur fallback parser lama tetap bekerja.
 */
function postValidateRawText(rawText: string, durationSeconds?: number | null): string {
  const parsed = tryParseEvalJson(rawText);
  if (!parsed) return rawText;
  try {
    return JSON.stringify(postValidateEvaluationResult(parsed, durationSeconds ?? undefined));
  } catch {
    return rawText;
  }
}

/**
 * Pass 2 / Stage 6 jalur server: panggil /api/evaluate/analyze dan konsumsi SSE progress/result.
 * @returns rawText JSON evaluasi yang sudah post-validasi; error/stream putus -> AnalyzeHttpError.
 */
async function streamModelAnalysis(params: {
  fileUri: string;
  mimeType: string;
  modelPresetId: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  compactRetry: boolean;
  thinkingLevel?: ThinkingLevelOverride;
  onProgress: (pct: number) => void;
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    fileUri,
    mimeType,
    modelPresetId,
    userPrompt,
    isolateVoice,
    durationSeconds,
    compactRetry,
    thinkingLevel,
    onProgress,
    onStatus,
    signal,
  } = params;

  const res = await fetch('/api/evaluate/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiKeyHeaders() },
    body: JSON.stringify({
      fileUri,
      mimeType,
      modelPresetId,
      userPrompt,
      isolateVoice,
      durationSeconds:
        durationSeconds && Number.isFinite(durationSeconds)
          ? Math.round(durationSeconds)
          : undefined,
      compactRetry,
      thinkingLevel,
    }),
    signal,
  });

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new AnalyzeHttpError(
      errData.error || `Server analisis mengembalikan status ${res.status}.`,
      res.status
    );
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream') || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { rawText?: string; error?: string };
    if (json.rawText) return postValidateRawText(json.rawText, durationSeconds);
    throw new AnalyzeHttpError(json.error || 'Respons server tidak valid.', res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let resultText: string | null = null;

  const processSseEvent = (rawEvent: string) => {
    const dataLines = rawEvent
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;

    let parsed: {
      type?: string;
      chars?: number;
      rawText?: string;
      error?: string;
      status?: number;
      code?: string;
      stage?: string;
      message?: string;
    };
    try {
      parsed = JSON.parse(dataLines.join('\n')) as typeof parsed;
    } catch {
      return;
    }

    if (parsed.type === 'progress') {
      if (parsed.message) onStatus?.(parsed.message);
      const chars = Number(parsed.chars ?? 0);
      const pct = Math.min(98, 90 + Math.floor(chars / 700));
      onProgress(pct);
    } else if (parsed.type === 'result' && parsed.rawText) {
      resultText = parsed.rawText;
    } else if (parsed.type === 'error') {
      throw new AnalyzeHttpError(
        maskApiKeysInText(parsed.error || 'Terjadi kesalahan saat menganalisis video.'),
        parsed.status,
        parsed.code
      );
    }
  };

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }

    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        processSseEvent(buffer);
      }
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() || '';

    for (const rawEvent of events) {
      processSseEvent(rawEvent);
    }
  }

  if (!resultText) {
    throw new AnalyzeHttpError(
      'empty_response: Koneksi streaming terputus sebelum hasil evaluasi selesai.',
      504,
      'empty_response'
    );
  }

  return postValidateRawText(resultText, durationSeconds);
}

/** Level berpikir yang boleh dipilih pengguna lewat UI Mode Berpikir. */
export type ThinkingLevelOverride = 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

type DirectThinkingLevel = 'MINIMAL' | ThinkingLevelOverride;

const DIRECT_MODEL_MAP: Record<
  string,
  { apiModel: string; thinkingLevel?: DirectThinkingLevel }
> = {
  'gemini-helium': { apiModel: 'gemini-helium', thinkingLevel: 'HIGH' },
  'gemini-4-hydrogen': { apiModel: 'gemini-4-hydrogen', thinkingLevel: 'HIGH' },
  'gemini-4-hydrogen-fast': { apiModel: 'gemini-4-hydrogen', thinkingLevel: 'MEDIUM' },
  'gemini-3.8-flash': { apiModel: 'gemini-3.8-flash', thinkingLevel: 'LOW' },
  'gemini-3.6-flash': { apiModel: 'gemini-3.6-flash' },
};

type DirectThinkingTask = 'metadata' | 'rubric';
type VideoProcessingMode = 'STATIC' | 'AGENTIC';

/**
 * Petakan ID preset model ke spesifikasi direct (apiModel + thinkingLevel default).
 * Model `gemini-*` tak dikenal memakai dirinya sendiri; lainnya fallback ke Helium.
 */
function getDirectModelSpec(modelPresetId: string): {
  apiModel: string;
  thinkingLevel?: DirectThinkingLevel;
} {
  return (
    DIRECT_MODEL_MAP[modelPresetId] ||
    (modelPresetId.startsWith('gemini-')
      ? { apiModel: modelPresetId }
      : DIRECT_MODEL_MAP[HELIUM_MODEL_ID])
  );
}

// Routing thinking per tugas: metadata/transcript polish ringan -> MINIMAL pada
// gemini-helium (LOW pada gemini-4-hydrogen), rubrik inti -> HIGH (tidak pernah xhigh),
// model lain mengikuti plafon preset-nya.
function resolveDirectThinkingLevel(
  modelPresetId: string,
  task: DirectThinkingTask
): DirectThinkingLevel | undefined {
  const spec = getDirectModelSpec(modelPresetId);
  if (modelPresetId === HELIUM_MODEL_ID || spec.apiModel === HELIUM_MODEL_ID) {
    return task === 'metadata' ? 'MINIMAL' : 'HIGH';
  }
  if (!spec.thinkingLevel) return undefined;
  if (task === 'metadata') return 'LOW';
  return 'HIGH';
}

/**
 * Cek apakah model direct mendukung field `mediaProcessing` pada Part video.
 */
function supportsVideoProcessing(apiModel: string): boolean {
  return (
    apiModel === HELIUM_MODEL_ID ||
    apiModel.startsWith('gemini-4') ||
    apiModel === 'gemini-3.8-flash' ||
    apiModel === 'gemini-3.6-flash'
  );
}

/**
 * Tentukan mode pemrosesan video direct; selalu 'STATIC' agar tidak ada round-trip AGENTIC lambat.
 */
function resolveVideoProcessingMode(
  durationSeconds?: number | null
): VideoProcessingMode {
  // Klip roleplay: Stage 5 sudah menyediakan transkrip, jadi default STATIC
  // menghindari round-trip AGENTIC yang lambat (durasi tetap dipertahankan untuk kompatibilitas).
  void durationSeconds;
  return 'STATIC';
}

/**
 * Tambahkan `mediaProcessing` ke Part video (fileData/inlineData) secara rekursif.
 * @returns salinan struktur berisi Part video dengan mode pemrosesan.
 */
function applyMediaProcessingToVideoParts<T>(
  value: T,
  processing: VideoProcessingMode
): T {
  if (Array.isArray(value)) {
    return value.map((item) => applyMediaProcessingToVideoParts(item, processing)) as T;
  }
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    out[key] = applyMediaProcessingToVideoParts(val, processing);
  }
  const fileData = out.fileData as { mimeType?: unknown } | undefined;
  const inlineData = out.inlineData as { mimeType?: unknown } | undefined;
  const mimeType =
    typeof fileData?.mimeType === 'string'
      ? fileData.mimeType
      : typeof inlineData?.mimeType === 'string'
        ? inlineData.mimeType
        : '';
  if (mimeType.toLowerCase().startsWith('video/')) {
    out.mediaProcessing = processing;
  }
  return out as T;
}

/**
 * Tentukan mode pemrosesan video untuk model direct (undefined bila model tak mendukung).
 */
function getDirectProcessingConfig(
  modelPresetId: string,
  durationSeconds?: number | null
): VideoProcessingMode | undefined {
  const spec = getDirectModelSpec(modelPresetId);
  if (!supportsVideoProcessing(spec.apiModel)) return undefined;
  return resolveVideoProcessingMode(durationSeconds);
}

const UPLOAD_RETRY_DELAYS_SEC = [3, 6, 12] as const;

class UploadHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'UploadHttpError';
    this.status = status;
  }
}

/**
 * Cek apakah error unggah layak di-retry: 408/429/5xx atau kegagalan jaringan; 400/401/403 tidak.
 */
function isRetryableUploadError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  const status = err instanceof UploadHttpError ? err.status : undefined;
  if (status === 400 || status === 401 || status === 403) return false;
  if (status !== undefined) {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /failed to fetch|network|koneksi terputus|networkerror|load failed|timeout|timed out/i.test(msg);
}

/**
 * Stage 2 (mode direct BYOK): unggah file ke Gemini dengan retry exponential backoff (3/6/12 dtk).
 * @returns metadata file Gemini; AbortError diteruskan, error non-retry langsung dilempar.
 */
async function uploadDirectWithApiKey(params: {
  file: File;
  apiKey: string;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { signal, onStatus } = params;

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      return await attemptDirectUpload(params);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (!isRetryableUploadError(err) || attempt >= UPLOAD_RETRY_DELAYS_SEC.length) throw err;

      const reason =
        err instanceof UploadHttpError ? `Server sibuk (${err.status})` : 'Koneksi terputus';
      const waitSec = UPLOAD_RETRY_DELAYS_SEC[attempt];
      for (let sec = waitSec; sec >= 1; sec--) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        onStatus(`${reason}, mencoba unggah ulang (${attempt + 1}/3) dalam ${sec} dtk...`);
        await abortableDelay(1000, signal);
      }
    }
  }
}

/**
 * Satu percobaan unggah langsung ke Gemini Files API (resumable start + XHR upload, finalize).
 * Melaporkan progres 0-40%; melempar UploadHttpError/Error bila gagal.
 */
async function attemptDirectUpload(params: {
  file: File;
  apiKey: string;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { file, apiKey, onProgress, onStatus, signal } = params;
  const mimeType = file.type || 'video/mp4';

  onStatus('Mengunggah Video...');
  // Timeout 30 dtk untuk resumable start agar fetch yang macet tidak menggantung selamanya;
  // abort eksternal (tombol batal) tetap diteruskan sebagai AbortError.
  const startController = new AbortController();
  let startTimedOut = false;
  const startTimer = window.setTimeout(() => {
    startTimedOut = true;
    startController.abort();
  }, 30_000);
  const onStartExternalAbort = () => startController.abort(signal?.reason);
  if (signal?.aborted) {
    startController.abort(signal.reason);
  } else {
    signal?.addEventListener('abort', onStartExternalAbort, { once: true });
  }
  let startRes: Response;
  try {
    startRes = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
      method: 'POST',
      signal: startController.signal,
      headers: {
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(file.size),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: file.name } }),
    });
  } catch (err) {
    if (startTimedOut && !signal?.aborted) {
      throw new Error('Koneksi terputus: timeout memulai unggahan video ke Gemini (30 dtk).');
    }
    throw err;
  } finally {
    window.clearTimeout(startTimer);
    signal?.removeEventListener('abort', onStartExternalAbort);
  }

  if (!startRes.ok) {
    if (startRes.status === 400 || startRes.status === 401 || startRes.status === 403) {
      throw new UploadHttpError(
        `API Key tidak valid atau akses ditolak (${startRes.status}). Periksa Gemini API Key Anda di Settings > Konfigurasi API Key.`,
        startRes.status
      );
    }
    throw new UploadHttpError(
      `Gagal memulai unggahan ke Gemini (${startRes.status}).`,
      startRes.status
    );
  }

  const uploadUrl =
    startRes.headers.get('x-goog-upload-url') || startRes.headers.get('X-Goog-Upload-URL');
  if (!uploadUrl) {
    throw new Error('Header X-Goog-Upload-URL tidak ditemukan dari Gemini.');
  }

  return await new Promise<UploadedGeminiFile>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const xhr = new XMLHttpRequest();
    let stallTimer: number | undefined;
    const clearStallWatchdog = () => {
      if (stallTimer !== undefined) {
        window.clearTimeout(stallTimer);
        stallTimer = undefined;
      }
    };
    const cleanup = () => {
      clearStallWatchdog();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      xhr.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    // Watchdog stall 30 dtk: direset setiap ada progres unggahan; bila unggahan
    // berhenti membuat progres, abort dan reject sebagai timeout yang bisa di-retry.
    let stallTimedOut = false;
    const armStallWatchdog = () => {
      clearStallWatchdog();
      stallTimer = window.setTimeout(() => {
        stallTimer = undefined;
        stallTimedOut = true;
        cleanup();
        xhr.abort();
        reject(new Error('Koneksi terputus: unggahan berhenti tanpa progres (timeout 30 dtk).'));
      }, 30_000);
    };

    xhr.timeout = 90_000;
    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Koneksi terputus: timeout mengunggah video ke Gemini (90 dtk).'));
    };
    xhr.onabort = () => {
      cleanup();
      if (stallTimedOut && !signal?.aborted) {
        reject(new Error('Koneksi terputus: unggahan berhenti tanpa progres (timeout 30 dtk).'));
        return;
      }
      reject(new DOMException('Aborted', 'AbortError'));
    };

    xhr.open('POST', uploadUrl, true);
    xhr.setRequestHeader('X-Goog-Upload-Offset', '0');
    xhr.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');

    xhr.upload.onprogress = (ev) => {
      armStallWatchdog();
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(40, Math.round((ev.loaded / ev.total) * 40)));
      }
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { file?: UploadedGeminiFile };
          if (!parsed.file?.name) {
            reject(new Error('Metadata file video tidak ditemukan dari respons Gemini.'));
            return;
          }
          resolve({
            ...parsed.file,
            mimeType: parsed.file.mimeType || mimeType,
          });
        } catch {
          reject(new Error('Gagal membaca respons metadata file video dari Gemini.'));
        }
      } else {
        reject(new UploadHttpError(`Gagal mengunggah video ke Gemini (${xhr.status}).`, xhr.status));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Koneksi terputus saat mengunggah video ke Gemini.'));
    };

    armStallWatchdog();
    xhr.send(file);
  });
}

/**
 * Stage 2 (mode direct): polling status file Gemini via API sampai siap (bukan PROCESSING).
 * Timeout 2 menit (wall-clock) / >200 percobaan atau state FAILED -> melempar Error; @returns file siap.
 */
async function waitDirectFileReady(params: {
  initialFile: UploadedGeminiFile;
  apiKey: string;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { initialFile, apiKey, onProgress, onStatus, signal } = params;
  const MAX_WAIT_READY_MS = 120_000;
  const startedAt = Date.now();
  let current = initialFile;
  let attempts = 0;

  while (current.state === 'PROCESSING' || !current.uri) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (Date.now() - startedAt > MAX_WAIT_READY_MS) {
      throw new Error('Waktu tunggu pemrosesan video di Gemini habis (2 menit).');
    }
    if (++attempts > 200) {
      throw new Error('Waktu tunggu pemrosesan video di Gemini habis (2 menit).');
    }
    onStatus('Memproses Video di Gemini...');
    onProgress(Math.min(85, 42 + Math.round(attempts * 0.5)));

    await abortableDelay(3000, signal);

    // Timeout 20 dtk per-request polling; timeout/5xx/429 bersifat sementara -> coba lagi.
    const pollController = new AbortController();
    let pollTimedOut = false;
    const pollTimer = window.setTimeout(() => {
      pollTimedOut = true;
      pollController.abort();
    }, 20_000);
    const onPollExternalAbort = () => pollController.abort(signal?.reason);
    if (signal?.aborted) {
      pollController.abort(signal.reason);
    } else {
      signal?.addEventListener('abort', onPollExternalAbort, { once: true });
    }
    let statusRes: Response | undefined;
    try {
      statusRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${current.name}`, {
        signal: pollController.signal,
        headers: { 'x-goog-api-key': apiKey },
      });
    } catch (err) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (pollTimedOut) continue;
      throw err;
    } finally {
      window.clearTimeout(pollTimer);
      signal?.removeEventListener('abort', onPollExternalAbort);
    }
    if (!statusRes) continue;
    if (!statusRes.ok) {
      if (statusRes.status === 429 || statusRes.status >= 500) continue;
      throw new Error(`Gagal memeriksa status video di Gemini (${statusRes.status}).`);
    }
    const data = (await statusRes.json()) as UploadedGeminiFile;
    current = {
      name: data.name || current.name,
      uri: data.uri || current.uri,
      mimeType: data.mimeType || current.mimeType,
      state: data.state,
    };
    if (current.state === 'FAILED') {
      throw new Error(
        'Pemrosesan file video di server Gemini gagal. Coba kompres atau ekspor ulang ke .mp4.'
      );
    }
  }

  if (!current.uri) {
    throw new Error('URI file video Gemini tidak ditemukan.');
  }

  return current;
}

/**
 * Panggil generateContent Gemini langsung dengan API key pengguna (dipakai Stage 3-6/polish/re-check).
 * Menerapkan timeout per-request, abort eksternal, dan fallback bertahap (processing/schema/media/thinking).
 * @returns teks jawaban ter-trim; error 400/401/403/404/timeout/empty/truncated -> AnalyzeHttpError.
 */
async function callDirectGemini(params: {
  apiKey: string;
  modelPresetId: string;
  contents: unknown[];
  systemInstruction?: string;
  mediaResolution?: 'HIGH' | 'MEDIUM' | 'LOW';
  thinkingLevel?: DirectThinkingLevel;
  processing?: VideoProcessingMode;
  responseMimeType?: string;
  responseJsonSchema?: unknown;
  temperature?: number;
  timeoutMs?: number;
  compactRetry?: boolean;
  signal?: AbortSignal;
  onWaitProgress?: (elapsedSec: number) => void;
}): Promise<string> {
  const {
    apiKey,
    modelPresetId,
    contents,
    systemInstruction,
    compactRetry = false,
    timeoutMs = 120_000,
    signal,
    onWaitProgress,
  } = params;

  const spec = getDirectModelSpec(modelPresetId);
  const isHeliumModel = modelPresetId === HELIUM_MODEL_ID || spec.apiModel === HELIUM_MODEL_ID;
  const systemText = systemInstruction;
  const thinkingLevel: DirectThinkingLevel | undefined =
    params.thinkingLevel ??
    (spec.thinkingLevel
      ? compactRetry
        ? isHeliumModel
          ? 'MINIMAL'
          : 'LOW'
        : spec.thinkingLevel
      : undefined);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    spec.apiModel
  )}:generateContent`;

  const callGemini = async (options: {
    contents: unknown[];
    systemInstruction?: string;
    mediaResolution?: 'HIGH' | 'MEDIUM' | 'LOW';
    thinkingLevel?: DirectThinkingLevel;
    processing?: VideoProcessingMode;
    responseMimeType?: string;
    responseJsonSchema?: unknown;
    temperature: number;
  }): Promise<string> => {
    const buildBody = (
      contents: unknown[],
      mediaResolution: 'HIGH' | 'MEDIUM' | 'LOW' | undefined,
      thinking: DirectThinkingLevel | undefined,
      responseJsonSchema: unknown,
      processing: VideoProcessingMode | undefined
    ) => {
      // Helium: temperature/topP/topK dibiarkan kosong (fixed server-side).
      const generationConfig: Record<string, unknown> = {};
      if (!isHeliumModel) {
        generationConfig.temperature = options.temperature;
      }
      if (options.responseMimeType) {
        generationConfig.responseMimeType = options.responseMimeType;
      }
      if (responseJsonSchema) {
        generationConfig.responseJsonSchema = responseJsonSchema;
      }
      if (mediaResolution) {
        generationConfig.mediaResolution = `MEDIA_RESOLUTION_${mediaResolution}`;
      }
      if (thinking) {
        generationConfig.thinkingConfig = { thinkingLevel: thinking };
      }
      // mediaProcessing adalah field per-Part video (bukan generationConfig) agar
      // tidak ditolak 400/404 dan default STATIC menghindari round-trip AGENTIC.
      const requestContents = processing
        ? applyMediaProcessingToVideoParts(contents, processing)
        : contents;
      return JSON.stringify({
        ...(options.systemInstruction
          ? { systemInstruction: { parts: [{ text: options.systemInstruction }] } }
          : {}),
        contents: requestContents,
        generationConfig,
      });
    };

    const request = async (body: string): Promise<string> => {
      // Timeout per-request: fetch yang macet diabort setelah timeoutMs (default 120 dtk, Stage 6 90 dtk);
      // abort eksternal (tombol batal) tetap diteruskan apa adanya.
      const controller = new AbortController();
      const startedAt = Date.now();
      let timedOut = false;
      const timeoutTimer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const waitTimer = onWaitProgress
        ? window.setInterval(() => {
            onWaitProgress(Math.round((Date.now() - startedAt) / 1000));
          }, 5000)
        : undefined;
      const onExternalAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) {
        controller.abort(signal.reason);
      } else {
        signal?.addEventListener('abort', onExternalAbort, { once: true });
      }
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body,
        });

        if (!res.ok) {
          recordGeminiKeyError(apiKey, res.status);
          const errBody = await res.text().catch(() => '');
          const safeErrBody = maskApiKeysInText(errBody.slice(0, 180), [apiKey]);
          throw new AnalyzeHttpError(
            safeErrBody || `Gemini API Error (${res.status})`,
            res.status
          );
        }

        const data = (await res.json()) as {
          candidates?: Array<{
            finishReason?: string;
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };
        const candidate = data.candidates?.[0];
        const rawText = (candidate?.content?.parts || [])
          .map((p) => p.text || '')
          .join('')
          .trim();

        if (!rawText) {
          throw new AnalyzeHttpError(
            'empty_response: AI mengembalikan respons kosong.',
            502,
            'empty_response'
          );
        }
        if (candidate?.finishReason === 'MAX_TOKENS') {
          throw new AnalyzeHttpError(
            'truncated_json: Hasil JSON dari AI terpotong karena respons terlalu panjang.',
            502,
            'truncated_json'
          );
        }
        recordGeminiKeySuccess(apiKey);
        return rawText;
      } catch (err) {
        // Timeout (bukan batal manual) -> 408 agar retry/fallback lapisan pemanggil berjalan,
        // bukan berhenti sebagai AbortError.
        if (timedOut && !signal?.aborted) {
          throw new AnalyzeHttpError(
            `timeout: Respons Gemini tidak selesai dalam ${Math.round(timeoutMs / 1000)} dtk.`,
            408
          );
        }
        throw err;
      } finally {
        window.clearTimeout(timeoutTimer);
        if (waitTimer !== undefined) window.clearInterval(waitTimer);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    };

    // Fallback aman bertahap: buang mediaProcessing bila ditolak,
    // buang responseJsonSchema bila ditolak, mediaResolution -> MEDIUM -> LOW, dan thinking -> (tanpa thinking).
    let curContents = options.contents;
    let curMedia = options.mediaResolution;
    let curThinking = options.thinkingLevel ?? thinkingLevel;
    if (curThinking === 'XHIGH' && rejectedApiFeatures.has(`${spec.apiModel}:thinking:XHIGH`)) {
      curThinking = 'HIGH';
    } else if (curThinking === 'MINIMAL' && rejectedApiFeatures.has(`${spec.apiModel}:thinking:MINIMAL`)) {
      curThinking = undefined;
    }
    let curSchema = options.responseJsonSchema;
    let curProcessing =
      options.processing && !rejectedApiFeatures.has(`${spec.apiModel}:processing`)
        ? options.processing
        : undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(
          buildBody(curContents, curMedia, curThinking, curSchema, curProcessing)
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const status = getAnalyzeErrorStatus(err);
        if (status !== 400 && status !== 404) throw err;
        const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
        let degraded = false;
        const isGenericInvalid = msg.includes('invalid argument');
        const explicitProcessingIssue =
          msg.includes('processing') ||
          msg.includes('agentic') ||
          msg.includes('static') ||
          msg.includes('mediaprocessing') ||
          msg.includes('media_processing');
        const explicitSchemaIssue =
          msg.includes('responsejsonschema') ||
          msg.includes('response_json_schema') ||
          msg.includes('schema');
        const explicitMediaIssue = msg.includes('media') || msg.includes('resolution');
        const explicitThinkingIssue = msg.includes('thinking');

        // Degrade spesifik bila pesan error menyebut fitur secara eksplisit;
        // bila hanya 'invalid argument' generik, degrade satu fitur per percobaan
        // dan jangan meracuni cache sesi rejectedApiFeatures.
        if (Boolean(curProcessing) && explicitProcessingIssue) {
          rejectedApiFeatures.add(`${spec.apiModel}:processing`);
          curProcessing = undefined;
          degraded = true;
        }
        if (Boolean(curSchema) && explicitSchemaIssue) {
          curSchema = undefined;
          degraded = true;
        }
        if (Boolean(curMedia) && explicitMediaIssue) {
          if (curMedia === 'HIGH') {
            curMedia = 'MEDIUM';
            degraded = true;
          } else if (curMedia === 'MEDIUM') {
            curMedia = 'LOW';
            degraded = true;
          }
        }
        if (Boolean(curThinking) && explicitThinkingIssue) {
          if (curThinking === 'XHIGH') {
            rejectedApiFeatures.add(`${spec.apiModel}:thinking:XHIGH`);
            curThinking = 'HIGH';
            degraded = true;
          } else if (curThinking === 'HIGH') {
            curThinking = 'MEDIUM';
            degraded = true;
          } else if (curThinking === 'MEDIUM') {
            curThinking = undefined;
            degraded = true;
          } else if (curThinking === 'LOW') {
            curThinking = undefined;
            degraded = true;
          } else if (curThinking === 'MINIMAL') {
            rejectedApiFeatures.add(`${spec.apiModel}:thinking:MINIMAL`);
            curThinking = undefined;
            degraded = true;
          }
        }
        if (!degraded && isGenericInvalid) {
          if (curProcessing) {
            // Cache penolakan processing per model agar panggilan berikutnya
            // (termasuk rotasi model di Stage 3-4) langsung bersih tanpa 400 ulang.
            rejectedApiFeatures.add(`${spec.apiModel}:processing`);
            curProcessing = undefined;
            degraded = true;
          } else if (curSchema) {
            curSchema = undefined;
            degraded = true;
          } else if (curThinking === 'XHIGH') {
            curThinking = 'HIGH';
            degraded = true;
          } else if (curThinking === 'MINIMAL' || curThinking === 'LOW' || curThinking === 'MEDIUM') {
            curThinking = undefined;
            degraded = true;
          } else if (curThinking === 'HIGH') {
            curThinking = 'MEDIUM';
            degraded = true;
          } else if (curMedia === 'HIGH') {
            curMedia = 'MEDIUM';
            degraded = true;
          } else if (curMedia === 'MEDIUM') {
            curMedia = 'LOW';
            degraded = true;
          }
        }
        if (!degraded || attempt >= 7) throw err;
      }
    }
  };

  return (
    await callGemini({
      contents,
      systemInstruction: systemText,
      mediaResolution: params.mediaResolution,
      thinkingLevel,
      processing: params.processing,
      responseMimeType: params.responseMimeType,
      responseJsonSchema: params.responseJsonSchema,
      temperature: params.temperature ?? 0.1,
    })
  ).trim();
}

/**
 * Hapus file Gemini di latar belakang (best-effort, keepalive) untuk cleanup upload direct.
 */
function deleteDirectFile(apiKey: string, name: string | undefined): void {
  if (!name) return;
  void fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
    method: 'DELETE',
    keepalive: true,
    headers: { 'x-goog-api-key': apiKey },
  }).catch(() => {});
}

/**
 * Bungkus Blob audio menjadi File .wav dengan nama turunan dari nama video sumber.
 */
function toWavFile(blob: Blob, sourceName: string, suffix = ''): File {
  const base = sourceName.replace(/\.[^.]+$/, '') || 'audio';
  return new File([blob], `${base}${suffix}.wav`, { type: 'audio/wav' });
}

const REVERIFY_STOPWORDS = new Set([
  'yang', 'dan', 'untuk', 'dengan', 'pada', 'adalah', 'tidak', 'atau', 'dari', 'dalam', 'poin',
  'gagal', 'terdeteksi', 'terdengar', 'jelas', 'salah', 'dengar',
]);

/**
 * Pecah alasan re-verify menjadi token kata kunci (>=4 huruf, minus stopword) untuk pencocokan.
 */
function reasonTokens(reason: string): string[] {
  return (reason || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !REVERIFY_STOPWORDS.has(t));
}

/**
 * Konversi timestamp `[MM:SS]` atau `[HH:MM:SS]` menjadi detik.
 * @returns Detik atau null bila format tidak valid.
 */
function timeToSec(time: string): number | null {
  const parts = String(time || '')
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .trim()
    .split(':')
    .map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** Gabung hasil re-verify Stage 7 ke JSON cross-check: transkrip rentang + bukti; tanpa panggilan model kedua. */
function mergeReverifyIntoResult(
  rawJsonText: string,
  reverifyText: string,
  range: ReverifyRange,
  durationSeconds?: number | null
): string {
  const parsed = tryParseEvalJson(rawJsonText);
  const text = (reverifyText || '').trim();
  if (!parsed || !text) {
    return parsed ? JSON.stringify(parsed) : `${rawJsonText}\n\n[Re-verify terarget]\n${text}`;
  }

  const status = text.match(/Status:\s*(TERKONFIRMASI|TERBANTAHKAN|TIDAK JELAS)/i)?.[1]?.toUpperCase();
  const tokens = reasonTokens(range.reason || '');

  // Transkrip rentang: ganti baris "(tidak terdengar jelas)" di rentang, sisanya gabung tanpa duplikat.
  const transcript = [...(parsed.transcript || [])];
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^\[(\d{1,3}:\d{2}(?::\d{2})?)\]\s*([^:\n]+):\s*"?(.+?)"?\s*$/);
    if (!m) continue;
    const [, time, role, spoken] = m;
    const sec = timeToSec(time);
    const unclearIdx =
      sec !== null && sec >= range.startSec && sec <= range.endSec
        ? transcript.findIndex(
            (r) => {
              const rs = timeToSec(String(r.time || ''));
              return (
                rs !== null &&
                rs >= range.startSec &&
                rs <= range.endSec &&
                String(r.text || '').includes('tidak terdengar jelas')
              );
            }
          )
        : -1;
    if (unclearIdx >= 0) {
      transcript[unclearIdx] = { time: `[${time}]`, role: role.trim(), text: spoken.trim() };
    } else if (!transcript.some((r) => r.time?.replace(/^\[|\]$/g, '') === time && r.text === spoken.trim())) {
      transcript.push({ time: `[${time}]`, role: role.trim(), text: spoken.trim() });
    }
  }
  transcript.sort(
    (a, b) => (timeToSec(String(a.time || '')) ?? 0) - (timeToSec(String(b.time || '')) ?? 0)
  );
  parsed.transcript = transcript;

  // shortcut: TERKONFIRMASI hanya membalik poin/temuan yang token alasannya cocok; selain itu diagnosis cross-check tetap.
  if (status === 'TERKONFIRMASI' && tokens.length > 0) {
    const overlaps = (s: string) => tokens.some((t) => s.toLowerCase().includes(t));
    for (const item of parsed.scriptChecklist || []) {
      if (item.met === false && overlaps(`${item.point || ''} ${item.evidence || ''}`)) {
        item.met = true;
        item.timestamp = item.timestamp || '';
        item.evidence = `${item.evidence || ''} Re-verify mengonfirmasi pada rentang ${range.startSec}-${range.endSec} dtk.`.trim();
      }
    }
    parsed.findings = (parsed.findings || []).filter(
      (f) => !overlaps(`${f.wrong || ''} ${f.shouldBe || ''}`)
    );
  }

  parsed.fullReport = `${parsed.fullReport || ''}\n\n[Re-verify terarget ${range.startSec}-${range.endSec} dtk${status ? ` — ${status}` : ''}]\n${text}`.trim();
  parsed.needsReverify = false;
  parsed.reverifyRanges = [];

  try {
    return JSON.stringify(
      postValidateEvaluationResult(parsed, durationSeconds ?? undefined, {
        reverifyMismatch: status === 'TERBANTAHKAN' || status === 'TIDAK JELAS',
        reverifyStatus: status,
      })
    );
  } catch {
    return JSON.stringify(parsed);
  }
}

/** Catatan visual kosong saat Stage 3-4 degradasi; disimpan di checkpoint agar tidak diulang. */
const EMPTY_VISUAL_NOTE =
  '(Observasi visual Stage 3-4 tidak tersedia — semua model gagal (503/429/timeout/400). Penilaian Stage 6 WAJIB hanya berdasarkan transkrip audio Stage 5 dan telemetri bila ada; jangan menghukum poin visual yang tidak terobservasi.)';

const UNCLEAR_TRANSCRIPT_LINE_REGEX = /tidak terdengar jelas|tidak jelas/i;
const TIMESTAMPED_LINE_REGEX = /\[\d{1,3}:\d{2}(?::\d{2})?\]/;

/**
 * Cek apakah mayoritas (>= 60%) baris ber-timestamp pada transkrip Stage 5 hanya berisi penanda tidak jelas.
 */
function isTranscriptMostlyUnclear(text: string): boolean {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && TIMESTAMPED_LINE_REGEX.test(line));
  if (lines.length === 0) return false;
  const unclearCount = lines.filter((line) => UNCLEAR_TRANSCRIPT_LINE_REGEX.test(line)).length;
  return unclearCount / lines.length >= 0.6;
}

/**
 * Pipeline direct ringan per model: Stage 3-4 Visual/Movement (fileUri, HIGH) -> Stage 5 Audio-only
 * (audioFileUri) -> Stage 6 Cross-check 1 panggilan teks-only (tanpa kirim ulang video) via
 * buildPass2AuditPrompt + PASS2_RESPONSE_SCHEMA.
 * Stage 1-2 ditangani evaluateVideoDirect. Retry 429/503/500 di lapisan pemanggil.
 */
async function generateDirectContent(params: {
  apiKey: string;
  fileUri: string;
  mimeType: string;
  audioFileUri?: string;
  audioMimeType?: string;
  sourceFile?: File;
  modelPresetId: string;
  userPrompt: string;
  guidesText?: string;
  guideImages?: GuideItem[];
  auditMode?: AuditMode;
  auditorNotes?: string;
  isolateVoice: boolean;
  audioOnlyFastMode?: boolean;
  durationSeconds?: number | null;
  compactRetry: boolean;
  thinkingLevel?: ThinkingLevelOverride;
  stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string; transcribeFailed?: boolean; audioChunks?: Record<string, string> };
  onStatus?: (status: string) => void;
  onProgress?: (pct: number) => void;
  onStageProgress?: StageProgressCallback;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    apiKey,
    fileUri,
    mimeType,
    audioFileUri,
    audioMimeType,
    sourceFile,
    modelPresetId,
    userPrompt,
    isolateVoice,
    durationSeconds,
    compactRetry,
    onStatus,
    onProgress,
    onStageProgress,
    signal,
  } = params;
  const guidesText = (params.guidesText || '').trim() || userPrompt;
  const audioOnlyFastMode = Boolean(params.audioOnlyFastMode);
  const stage = (n: 1 | 2 | 3 | 4 | 5 | 6 | 7, label: string, detail: string) => {
    onStageProgress?.(n, label, detail);
    onStatus?.(detail);
  };
  const hasStandaloneAudio = Boolean(
    (audioFileUri && audioFileUri !== fileUri) || params.stageCheckpoint?.audioText
  );
  // Bila audio/transkrip berdiri sendiri, resolusi video Stage 3-4 dihemat ke LOW;
  // audio tetap dari file WAV terpisah sehingga kualitas audio tidak berkurang.
  const stage34MediaResolution: 'HIGH' | 'LOW' = hasStandaloneAudio ? 'LOW' : 'HIGH';
  const coreThinkingLevel = resolveDirectThinkingLevel(modelPresetId, 'rubric');
  const metadataThinkingLevel = resolveDirectThinkingLevel(modelPresetId, 'metadata');
  // Mode berpikir selalu otomatis; override manual apa pun diabaikan.
  const gradingThinkingLevel = coreThinkingLevel;

  // Telemetri MediaPipe lokal berjalan paralel dengan Stage 3-4/5 (maks 20 dtk; gagal -> '').
  // Checkpoint: bila sudah tersimpan dari percobaan sebelumnya, jangan jalankan MediaPipe lagi.
  const visionTelemetryPromise = audioOnlyFastMode
    ? Promise.resolve('')
    : params.stageCheckpoint?.visionTelemetry !== undefined
      ? Promise.resolve(params.stageCheckpoint.visionTelemetry)
      : sourceFile && durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? extractVideoVisionTelemetry(sourceFile, durationSeconds, signal)
            .catch(() => '')
            .then((res) => {
              if (params.stageCheckpoint) {
                params.stageCheckpoint.visionTelemetry = res;
              }
              return res;
            })
        : Promise.resolve('');

  // Stage 3-4: satu panggilan visual/movement (HIGH); gunakan checkpoint bila sudah ada (fallback/rotasi Stage 5).
  // Stage 3-5 dibungkus sebagai fungsi agar bisa berjalan paralel via Promise.all bila keduanya
  // belum tersimpan di checkpoint dan mode bukan visual_inspection (lihat dispatch di bawah).
  let visualText = (params.stageCheckpoint?.visualText || '').trim();
  let audioText = (params.stageCheckpoint?.audioText || '').trim();
  // Mode Cepat: Stage 3-4 dilewati sepenuhnya; Stage 6 hanya dari transkrip Stage 5 + catatan kosong ini.
  if (audioOnlyFastMode) {
    visualText = EMPTY_VISUAL_NOTE;
    if (params.stageCheckpoint) params.stageCheckpoint.visualText = EMPTY_VISUAL_NOTE;
  }
  // Degradasi anggun Stage 3-4: bila transkrip Stage 5 sudah ada dan semua model
  // gagal, Stage 6 tetap berjalan dari transkrip + catatan visual kosong ini.
  const degradeVisualAfterFailure = (err: unknown): void => {
    console.warn(
      `[Stage 3-4] Semua model gagal observasi visual; lanjut Stage 6 dari transkrip Stage 5 saja. Penyebab terakhir: ${maskApiKeysInText(err instanceof Error ? err.message : String(err || 'tidak diketahui'), [apiKey])}`
    );
    stage(
      4,
      'Observasi visual & gerakan',
      'Observasi visual gagal di semua model — lanjut ke Stage 6 memakai transkrip audio saja...'
    );
    visualText = EMPTY_VISUAL_NOTE;
    // Cache hasil degradasi di checkpoint: rotasi model/compact-retry berikutnya
    // memakai catatan kosong ini dan tidak pernah menjalankan Stage 3-4 lagi.
    if (params.stageCheckpoint) {
      params.stageCheckpoint.visualText = EMPTY_VISUAL_NOTE;
    }
  };

  const runVisualObservation = async (): Promise<string> => {
    const startedAt = Date.now();
    const STAGE3_TIMEOUT_MS = 60_000;
    const STAGE3_BUDGET_MS = 45_000;
    // 'auto' selalu mulai dari Helium; kandidat = seluruh rantai Auto ter-dedupe
    // agar helium -> hydrogen -> 3.8-flash -> 3.6-flash benar-benar terrotasi.
    const primaryModel = modelPresetId === 'auto' ? HELIUM_MODEL_ID : modelPresetId;
    const candidateModels = [
      ...new Set([primaryModel, ...getDirectFallbackChain(primaryModel)]),
    ];
    const STAGE3_MAX_ATTEMPTS = candidateModels.length;
    let forceLowMedia = false;
    let lastError: unknown;
    try {
      for (let attempt = 1; attempt <= STAGE3_MAX_ATTEMPTS; attempt++) {
        const remainingMs = STAGE3_BUDGET_MS - (Date.now() - startedAt);
        if (remainingMs <= 0) break;

        const activeModelId = candidateModels[Math.min(attempt - 1, candidateModels.length - 1)];
        const activeModelLabel = getDirectModelLabel(activeModelId);
        const activeMediaResolution = forceLowMedia ? 'LOW' : stage34MediaResolution;
        const attemptTimeoutMs = Math.min(STAGE3_TIMEOUT_MS, remainingMs);
        // processing/thinking dihitung per model aktif — jangan wariskan
        // processing/thinking model luar (mis. Helium MINIMAL/STATIC) ke model
        // berikutnya, itu penyebab 400 pada permintaan pertama model rotasi.
        const activeProcessing = rejectedApiFeatures.has(
          `${getDirectModelSpec(activeModelId).apiModel}:processing`
        )
          ? undefined
          : getDirectProcessingConfig(activeModelId, durationSeconds);
        const activeThinking = resolveDirectThinkingLevel(activeModelId, 'metadata');

        stage(
          3,
          'Observasi visual & gerakan',
          attempt === 1
            ? `Mengamati gestur, postur & objek frame demi frame... [${activeModelLabel}, percobaan ${attempt}/${STAGE3_MAX_ATTEMPTS}]`
            : `Mengganti model observasi visual ke ${activeModelLabel} (resolusi ${activeMediaResolution})... [${activeModelLabel}, percobaan ${attempt}/${STAGE3_MAX_ATTEMPTS}]`
        );
        onProgress?.(58);

        try {
          const observedText = (
            await callDirectGemini({
              apiKey,
              modelPresetId: activeModelId,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      fileData: { fileUri, mimeType },
                    },
                    { text: buildVisualMovementPrompt({ durationSeconds, auditMode: params.auditMode }) },
                  ],
                },
              ],
              mediaResolution: activeMediaResolution,
              thinkingLevel: activeThinking,
              processing: activeProcessing,
              temperature: 0.1,
              timeoutMs: attemptTimeoutMs,
              signal,
              onWaitProgress: (sec) =>
                stage(
                  3,
                  'Observasi visual & gerakan',
                  `Mengamati gestur, postur & objek frame demi frame... menunggu respons Gemini ${sec} dtk [${activeModelLabel}, percobaan ${attempt}/${STAGE3_MAX_ATTEMPTS}]...`
                ),
            })
          ).trim();
          if (!observedText) {
            throw new AnalyzeHttpError(
              'empty_response: Observasi visual (Stage 3-4) tidak menghasilkan teks.',
              502,
              'empty_response'
            );
          }
          if (params.stageCheckpoint) {
            params.stageCheckpoint.visualText = observedText;
          }
          stage(4, 'Observasi visual & gerakan', `Observasi visual selesai (${observedText.length} karakter)...`);
          return observedText;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          lastError = err;
          const status = getAnalyzeErrorStatus(err);
          const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
          const isTimeout = status === 408 || msg.includes('timeout');
          // 503/429/timeout/400/404/5xx pada satu model TIDAK mengakhiri video:
          // catat penolakan fitur (400/404), lalu rotasi bersih ke model berikutnya.
          const isRetryableStage3 =
            isTimeout ||
            status === 400 ||
            status === 404 ||
            status === 429 ||
            status === 500 ||
            status === 502 ||
            status === 503 ||
            status === 504;
          if ((status === 400 || status === 404) && activeProcessing) {
            rejectedApiFeatures.add(`${getDirectModelSpec(activeModelId).apiModel}:processing`);
          }
          if (isRetryableStage3 && attempt < STAGE3_MAX_ATTEMPTS && Date.now() - startedAt < STAGE3_BUDGET_MS) {
            if (isTimeout) forceLowMedia = true;
            continue;
          }
          if (isRetryableStage3) {
            throw new AnalyzeHttpError(
              `Stage 3 (Observasi visual) gagal setelah ${attempt} percobaan (${Math.round((Date.now() - startedAt) / 1000)} dtk): ${err instanceof Error ? err.message : String(err)}`,
              status ?? 408,
              'stage3_retry_exhausted'
            );
          }
          throw err;
        }
      }
      throw new AnalyzeHttpError(
        `Stage 3 (Observasi visual) melewati batas waktu 45 dtk: ${lastError instanceof Error ? lastError.message : String(lastError || 'timeout')}`,
        getAnalyzeErrorStatus(lastError) ?? 408,
        'stage3_retry_exhausted'
      );
    } finally {
      logEvalTimer('Stage 3-4 Visual', startedAt);
    }
  };

  // Stage 5: audio-only 100% pada WAV murni (tanpa frame video); fallback ke video bila ekstraksi gagal.
  // Dilewati hanya untuk visual_inspection (deteksi Stage 1); roleplay/hybrid tetap menjalankan Stage 5.
  // Video >180 dtk: WAV diiris 150 dtk per chunk (overlap 5 dtk) agar transkrip tidak terpotong; gagal -> fileUri.
  const runAudioTranscription = async (): Promise<string> => {
    const startedAt = Date.now();
    let audioText = '';
    try {
    stage(5, 'Transkripsi audio-only', 'Mendengarkan audio murni & mentranskripsikan verbatim...');
    onProgress?.(72);
    if (sourceFile) {
      try {
        const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
        if (detectIsNoisyAudio(decodedAudio)) {
          stage(
            5,
            'Transkripsi audio-only',
            'Suara latar ramai terdeteksi — peredam bising otomatis diaktifkan...'
          );
        }
      } catch {
        // Abaikan kegagalan deteksi awal; ekstraksi audio menangani sendiri.
      }
    }
    const STAGE5_TIMEOUT_MS = 60_000;
    const waitStage5 = (sec: number) =>
      stage(
        5,
        'Transkripsi audio-only',
        `Mendengarkan audio murni & mentranskripsikan verbatim... menunggu respons Gemini ${sec} dtk (timeout 60 dtk)...`
      );
    const transcribeAudio = async (
      uri: string,
      audioMime: string,
      promptText: string,
      onWaitProgress: (elapsedSec: number) => void = waitStage5
    ) =>
      (
        await callDirectGemini({
          apiKey,
          modelPresetId,
          contents: [
            {
              role: 'user',
              parts: [{ fileData: { fileUri: uri, mimeType: audioMime } }, { text: promptText }],
            },
          ],
          thinkingLevel: coreThinkingLevel,
          temperature: 0.1,
          timeoutMs: STAGE5_TIMEOUT_MS,
          signal,
          onWaitProgress,
        })
      ).trim();
    const singlePassPrompt = () =>
      buildAudioTranscriptPrompt(guidesText, {
        isolateVoice,
        durationSeconds,
        auditMode: params.auditMode,
        scriptKeywords: extractScriptKeywords(guidesText),
      });
    const useChunks =
      !!sourceFile &&
      durationSeconds != null &&
      Number.isFinite(durationSeconds) &&
      durationSeconds > 180;
    if (!useChunks) {
      audioText = await transcribeAudio(
        audioFileUri || fileUri,
        audioMimeType || (audioFileUri ? 'audio/wav' : mimeType),
        singlePassPrompt()
      );
    } else {
      const tempAudioNames: string[] = [];
      const chunkCache =
        params.stageCheckpoint?.audioChunks ??
        (params.stageCheckpoint ? (params.stageCheckpoint.audioChunks = {}) : {});
      try {
        const duration = Math.floor(durationSeconds as number);
        const ranges: { startSec: number; endSec: number }[] = [];
        for (let s = 0; s < duration; s += 145) {
          ranges.push({ startSec: s, endSec: Math.min(s + 150, duration) });
        }
        const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
        let doneCount = 0;
        const chunkTexts = await Promise.all(
          ranges.map(async ({ startSec, endSec }, i) => {
            const cacheKey = `${startSec}-${endSec}`;
            if (chunkCache[cacheKey]) {
              doneCount++;
              stage(
                5,
                'Transkripsi audio-only',
                `Audio ${doneCount}/${ranges.length} memakai hasil tersimpan (${startSec}-${endSec} dtk)...`
              );
              return chunkCache[cacheKey];
            }
            const slice = await extractAudioBlobFromVideo(decodedAudio, { start: startSec, end: endSec });
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const uploaded = await uploadDirectWithApiKey({
              file: toWavFile(slice, sourceFile.name, `_audio${i + 1}`),
              apiKey,
              onProgress: () => {},
              onStatus: () => {},
              signal,
            });
            tempAudioNames.push(uploaded.name);
            const ready = await waitDirectFileReady({
              initialFile: uploaded,
              apiKey,
              onProgress: () => {},
              onStatus: () => {},
              signal,
            });
            const chunkText = await transcribeAudio(
              ready.uri!,
              ready.mimeType || 'audio/wav',
              buildAudioTranscriptPrompt(guidesText, {
                isolateVoice,
                durationSeconds: endSec - startSec,
                auditMode: params.auditMode,
                scriptKeywords: extractScriptKeywords(guidesText),
                chunkOffsetSec: startSec,
              }),
              (sec) =>
                stage(
                  5,
                  'Transkripsi audio-only',
                  `Audio paralel ${doneCount}/${ranges.length} selesai • bagian ${i + 1} (${startSec}-${endSec} dtk) menunggu ${sec} dtk (timeout 60 dtk)...`
                )
            );
            if (!chunkText) {
              throw new AnalyzeHttpError(
                'empty_response: Transkripsi audio per-chunk (Stage 5) tidak menghasilkan teks.',
                502,
                'empty_response'
              );
            }
            chunkCache[cacheKey] = chunkText;
            doneCount++;
            stage(
              5,
              'Transkripsi audio-only',
              `Audio ${doneCount}/${ranges.length} selesai (${startSec}-${endSec} dtk)...`
            );
            return chunkText;
          })
        );
        const seen = new Set<string>();
        const merged: string[] = [];
        for (const chunkText of chunkTexts) {
          for (const line of chunkText.split('\n')) {
            const key = line.trim().replace(/\s+/g, ' ');
            if (!key || seen.has(key)) continue;
            seen.add(key);
            merged.push(line.trim());
          }
        }
        audioText = merged.join('\n').trim();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const hasAudioOnlyUri = Boolean(audioFileUri && audioFileUri !== fileUri);
        onStatus?.(
          hasAudioOnlyUri
            ? 'Transkripsi audio per-chunk gagal; mencoba transkripsi file audio penuh...'
            : 'Transkripsi audio per-chunk gagal; memakai audio dari video...'
        );
        audioText = await transcribeAudio(
          hasAudioOnlyUri ? audioFileUri! : fileUri,
          hasAudioOnlyUri ? audioMimeType || 'audio/wav' : mimeType,
          singlePassPrompt()
        );
      } finally {
        for (const name of tempAudioNames) deleteDirectFile(apiKey, name);
      }
    }
    if (!audioText) {
      throw new AnalyzeHttpError(
        'empty_response: Transkripsi audio-only (Stage 5) tidak menghasilkan teks.',
        502,
        'empty_response'
      );
    }
    if (isTranscriptMostlyUnclear(audioText)) {
      stage(
        5,
        'Transkripsi audio-only',
        'Sebagian besar audio tidak jelas — mencoba ulang 1x memakai audio mentah tanpa peredam bising...'
      );
      let rawRetryName: string | undefined;
      try {
        let retryUri = '';
        let retryMime = 'audio/wav';
        if (sourceFile) {
          try {
            const decoded = await getCachedDecodedAudioBuffer(sourceFile);
            const rawWav = await extractAudioBlobFromVideo(decoded, undefined, {
              noisyRoomMode: false,
            });
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const uploadedRaw = await uploadDirectWithApiKey({
              file: toWavFile(rawWav, sourceFile.name, '_raw_audio'),
              apiKey,
              onProgress: () => {},
              onStatus: () => {},
              signal,
            });
            rawRetryName = uploadedRaw.name;
            const readyRaw = await waitDirectFileReady({
              initialFile: uploadedRaw,
              apiKey,
              onProgress: () => {},
              onStatus: () => {},
              signal,
            });
            retryUri = readyRaw.uri || '';
            retryMime = readyRaw.mimeType || 'audio/wav';
          } catch (rawErr) {
            if (rawErr instanceof DOMException && rawErr.name === 'AbortError') throw rawErr;
            retryUri = '';
          }
        }
        if (!retryUri && fileUri) {
          retryUri = fileUri;
          retryMime = mimeType;
        }
        if (retryUri) {
          const retryText = await transcribeAudio(retryUri, retryMime, singlePassPrompt());
          if (retryText && !isTranscriptMostlyUnclear(retryText)) {
            audioText = retryText;
          }
        }
      } finally {
        if (rawRetryName) deleteDirectFile(apiKey, rawRetryName);
      }
    }
    if (isTranscriptMostlyUnclear(audioText)) {
      if (params.stageCheckpoint) {
        delete params.stageCheckpoint.audioText;
        delete params.stageCheckpoint.audioChunks;
      }
      throw new AnalyzeHttpError(
        'Audio pada video terlalu pelan atau bising sehingga sebagian besar dialog tidak terdengar jelas. Pastikan suara terdengar jelas, atau klik "Buka di Gemini" / "Salin Prompt" untuk menilai langsung di Gemini.',
        422,
        'audio_unclear'
      );
    }
    if (params.stageCheckpoint) {
      params.stageCheckpoint.audioText = audioText;
    }
    return audioText;
    } finally {
      logEvalTimer('Stage 5 Audio/Transcribe', startedAt);
    }
  };

  // Paralel hanya bila Stage 3-4 dan Stage 5 sama-sama belum tersimpan di checkpoint dan
  // mode bukan visual_inspection; jalur checkpoint/visual_inspection tetap sekuensial di bawah.
  const shouldRunVisualAndAudioInParallel =
    !audioOnlyFastMode && params.auditMode !== 'visual_inspection' && !visualText && !audioText;
  if (audioOnlyFastMode) {
    // Branch A teks-only langsung: tanpa Stage 3-4 dan tanpa video; Stage 5 tetap dijalankan normal.
    stage(
      4,
      'Observasi visual & gerakan',
      'Mode Cepat: observasi visual dilewati — penilaian hanya dari suara & skrip...'
    );
    onProgress?.(68);
    if (audioText) {
      stage(
        5,
        'Transkripsi audio-only',
        `Memakai transkrip audio tersimpan (${audioText.length} karakter), lanjut Stage 6...`
      );
      onProgress?.(72);
    } else {
      audioText = await runAudioTranscription();
    }
  } else if (shouldRunVisualAndAudioInParallel) {
    const [visualRes, audioRes] = await Promise.allSettled([
      runVisualObservation(),
      runAudioTranscription(),
    ]);
    if (audioRes.status === 'fulfilled' && audioRes.value) {
      audioText = audioRes.value;
      if (params.stageCheckpoint) {
        params.stageCheckpoint.audioText = audioText;
      }
    }
    if (visualRes.status === 'fulfilled' && visualRes.value) {
      visualText = visualRes.value;
      if (params.stageCheckpoint) {
        params.stageCheckpoint.visualText = visualText;
      }
    } else if (visualRes.status === 'rejected') {
      // Transkrip Stage 5 sudah berhasil: degradasi anggun, jangan buang video.
      if (audioRes.status === 'fulfilled' && audioRes.value) {
        degradeVisualAfterFailure(visualRes.reason);
      } else {
        throw visualRes.reason;
      }
    }
    if (audioRes.status === 'rejected') {
      throw audioRes.reason;
    }
  } else {
    if (visualText) {
      stage(
        4,
        'Observasi visual & gerakan',
        `Memakai hasil observasi visual tersimpan (${visualText.length} karakter), lanjut Stage 5...`
      );
      onProgress?.(68);
    } else {
      try {
        visualText = await runVisualObservation();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        // Belum ada transkrip: jalankan Stage 5 dulu agar degradasi bisa dipakai.
        if (!audioText && params.auditMode !== 'visual_inspection') {
          try {
            audioText = await runAudioTranscription();
          } catch (audioErr) {
            if (audioErr instanceof DOMException && audioErr.name === 'AbortError') throw audioErr;
            throw err;
          }
        }
        if (audioText) {
          degradeVisualAfterFailure(err);
        } else {
          throw err;
        }
      }
    }
    if (audioText) {
      stage(
        5,
        'Transkripsi audio-only',
        `Memakai transkrip audio tersimpan (${audioText.length} karakter), lanjut Stage 6...`
      );
      onProgress?.(72);
    } else if (params.auditMode === 'visual_inspection') {
      stage(5, 'Transkripsi audio-only', 'Transkripsi audio dilewati untuk mode visual_inspection...');
      onProgress?.(72);
      audioText = '(Stage 5 dilewati untuk auditMode visual_inspection; tidak ada transkripsi audio.)';
    } else {
      audioText = await runAudioTranscription();
    }
  }
  if (params.stageCheckpoint) {
    params.stageCheckpoint.audioText = audioText;
  }

  // Stage 6: cross-check 1 panggilan teks-only — visual + audio + telemetri vs skrip (tanpa kirim ulang video).
  const visionTelemetry = (await visionTelemetryPromise).trim();
  if (params.stageCheckpoint) {
    params.stageCheckpoint.visionTelemetry = visionTelemetry;
  }
  stage(6, 'Cross-check kesesuaian skrip', 'Mengaudit visual & transkrip terhadap skrip (1 panggilan teks)...');
  const stage6StartedAt = Date.now();
  onProgress?.(86);
  const systemText = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;
  const learningContext = await getLearningContextForPrompt().catch(() => '');
  const guideImageParts = buildGuideImageParts(params.guideImages || []);
  const modelLabel = getDirectModelLabel(modelPresetId);
  const combinedObservation = [
    '[OBSERVASI VISUAL & GERAKAN — STAGE 3-4]',
    visualText.trim(),
    ...(visionTelemetry
      ? ['', '[TELEMETRI VISUAL OBJEKTIF — MEDIAPIPE]', visionTelemetry]
      : []),
    '',
    '[TRANSKRIP AUDIO VERBATIM — STAGE 5]',
    audioText.trim(),
  ].join('\n');
  const auditPrompt = buildPass2AuditPrompt(combinedObservation, guidesText, {
    durationSeconds,
    compact: compactRetry,
    auditorNotes: params.auditorNotes,
    learningContext,
    auditMode: params.auditMode,
  });
  const rawText = await executeWithModelBackoffRetry({
    attemptFn: async () => {
      const raw = await callDirectGemini({
        apiKey,
        modelPresetId,
        contents: [
          {
            role: 'user',
            parts: [...guideImageParts, { text: auditPrompt }],
          },
        ],
        systemInstruction: systemText,
        responseMimeType: 'application/json',
        responseJsonSchema: PASS2_RESPONSE_SCHEMA,
        thinkingLevel: compactRetry ? metadataThinkingLevel : gradingThinkingLevel,
        timeoutMs: 90_000,
        temperature: 0.1,
        signal,
        onWaitProgress: (sec) =>
          stage(
            6,
            'Cross-check kesesuaian skrip',
            `Mengaudit skrip, nominal, honorifik & visual dari observasi... menunggu respons Gemini ${sec} dtk (timeout 90 dtk)...`
          ),
      });
      const parsed = tryParseEvalJson(raw);
      if (!parsed) {
        throw new AnalyzeHttpError(
          'truncated_json: JSON hasil audit (Stage 6) tidak dapat diuraikan.',
          502,
          'truncated_json'
        );
      }
      return JSON.stringify(parsed);
    },
    modelLabel,
    onStatus: onStatus ?? (() => {}),
    onStageProgress,
    stage: { n: 6, label: 'Cross-check kesesuaian skrip' },
    signal,
  });
  onProgress?.(94);
  const validatedText = postValidateRawText(rawText, durationSeconds);

  // Stage 7 (targeted audio re-verify / double-check pass) disabled so evaluations finish right after Stage 6.
  logEvalTimer('Stage 6 total', stage6StartedAt);
  return validatedText;
}

/**
 * Helper manual pasca-analisis: transkripsikan ulang SATU rentang audio (1-by-1).
 * `range` memakai detik timeline video asli ({startSec,endSec} ReverifyRange atau {start,end});
 * `hint` menimpa `range.reason` sebagai alasan re-verify. Mengembalikan teks transkrip model.
 */
export async function recheckAudioSegment(
  file: File,
  range: ReverifyRange | { start: number; end: number; reason?: string },
  guidesText: string,
  customKey: string,
  _model: string,
  hint?: string
): Promise<string> {
  const apiKey = parseGeminiApiKeys(customKey)[0] || getCustomStoredApiKeys()[0] || '';
  if (!apiKey) {
    throw new Error('Gemini API Key belum diatur. Isi di Settings > Konfigurasi API Key.');
  }
  const startSec = 'startSec' in range ? Number(range.startSec) : Number(range.start);
  const endSec = 'endSec' in range ? Number(range.endSec) : Number(range.end);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || !(endSec > startSec)) {
    throw new Error(`Rentang re-check tidak valid: [${startSec}, ${endSec}].`);
  }
  const reason = (hint || '').trim() || ('reason' in range ? String(range.reason || '') : '');
  const dur = await getVideoDurationSeconds(file).catch(() => null);
  const paddedStartSec = Math.max(0, startSec - 4);
  const paddedEndSec = dur && Number.isFinite(dur) && dur > 0 ? Math.min(dur, endSec + 4) : endSec + 4;

  let sliceFileName: string | undefined;
  try {
    const decodedAudio = await getCachedDecodedAudioBuffer(file);
    const slice = await extractAudioBlobFromVideo(decodedAudio, { start: paddedStartSec, end: paddedEndSec });
    const sliceFile = toWavFile(slice, file.name, '_recheck');
    const uploaded = await uploadDirectWithApiKey({
      file: sliceFile,
      apiKey,
      onProgress: () => {},
      onStatus: () => {},
    });
    sliceFileName = uploaded.name;
    const ready = await waitDirectFileReady({
      initialFile: uploaded,
      apiKey,
      onProgress: () => {},
      onStatus: () => {},
    });
    const modelLabel = getDirectModelLabel(HELIUM_MODEL_ID) || 'Gemini';
    const callGeminiText = (promptText: string) =>
      callDirectGemini({
        apiKey,
        modelPresetId: HELIUM_MODEL_ID,
        contents: [
          {
            role: 'user',
            parts: [
              {
                fileData: { fileUri: ready.uri!, mimeType: ready.mimeType || 'audio/wav' },
              },
              { text: promptText },
            ],
          },
        ],
        temperature: 0.1,
      });
    const withRetry = (promptText: string) =>
      executeWithModelBackoffRetry({
        attemptFn: () => callGeminiText(promptText),
        modelLabel,
        onStatus: () => {},
      });
    const geminiOut = (
      await withRetry(
        buildTargetedReverifyPrompt({ startSec, endSec, reason }, reason, guidesText)
      )
    ).trim();
    return `[Engine: Gemini Audio]\n${geminiOut}`;
  } catch (err) {
    if (err instanceof Error) {
      err.message = maskApiKeysInText(err.message, [apiKey]);
    }
    throw err;
  } finally {
    deleteDirectFile(apiKey, sliceFileName);
  }
}

type EvaluateVideoDirectParams = {
  apiKey: string;
  file: File;
  initialModel: string;
  userPrompt: string;
  isolateVoice: boolean;
  audioOnlyFastMode?: boolean;
  durationSeconds?: number | null;
  guides?: GuideItem[];
  guidesText?: string;
  auditorNotes?: string;
  thinkingLevel?: ThinkingLevelOverride;
  prefetchedUpload?: PrefetchedVideoUpload;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
  onStageProgress?: StageProgressCallback;
  onFallback?: (modelId: string) => void;
  signal?: AbortSignal;
};

/**
 * Pipeline direct lengkap untuk satu Gemini key: Stage 1 checklist -> Stage 2 unggah video+audio ->
 * Stage 3-6 generateDirectContent dengan rantai fallback model & compact retry, Stage 7 re-verify opsional.
 * @returns { rawText, usedModel, didFallback }; error auth/kuota diteruskan untuk rotasi key.
 */
async function evaluateVideoDirectWithKey(
  params: EvaluateVideoDirectParams & {
    hasNextKey?: boolean;
    stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string; transcribeFailed?: boolean; audioChunks?: Record<string, string> };
  }
): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  return evaluateVideoDirectWithKeySinglePass(params);
}

/** Jalur direct satu panggilan Gemini per video, dengan compact retry bila JSON terpotong/kosong. */
async function evaluateVideoDirectWithKeySinglePass(
  params: EvaluateVideoDirectParams & {
    hasNextKey?: boolean;
    stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string; transcribeFailed?: boolean; audioChunks?: Record<string, string> };
  }
): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    apiKey,
    file,
    initialModel,
    userPrompt,
    isolateVoice,
    durationSeconds,
    guides,
    onProgress,
    onStatus,
    onStageChange,
    onStageProgress,
    onFallback,
    signal,
  } = params;
  const audioOnlyFastMode = Boolean(params.audioOnlyFastMode);

  const startedAt = Date.now();
  const guidesText =
    (params.guidesText || '').trim() ||
    (guides && guides.length > 0 ? buildBoundedGuidesText(guides) : '') ||
    userPrompt;
  const guideImages = (guides || []).filter((g) => buildGuideImageParts([g]).length > 0);
  const stage = (detail: string) => onStatus(detail);
  let uploadedFileName: string | undefined;
  let uploadedAudioFileName: string | undefined;

  try {
    onStageChange?.('uploading');
    onProgress(0);
    stage(audioOnlyFastMode ? 'Mode Cepat: menyiapkan audio...' : 'Mengunggah Video...');
    let readyFile: UploadedGeminiFile | undefined;
    let readyAudioFile: UploadedGeminiFile | undefined;
    if (!audioOnlyFastMode) {
      const prefetched = params.prefetchedUpload;
      const initialFile = prefetched?.initialFile && prefetched.directApiKey === apiKey && prefetched.filteredFile === file
        ? (prefetched.consumed = true, prefetched.initialFile)
        : await uploadDirectWithApiKey({ file, apiKey, onProgress: (pct) => onProgress(Math.round(pct * 0.35)), onStatus, signal });
      uploadedFileName = initialFile.name;
      readyFile = await waitDirectFileReady({
        initialFile,
        apiKey,
        onProgress: (pct) => onProgress(Math.round(18 + Math.max(0, pct - 42) * 0.25)),
        onStatus,
        signal,
      });
    }

    const wavBlob = audioOnlyFastMode ? await getCachedFullWav16kBlob(file) : await getCachedFullWav16kBlob(file);
    stage(audioOnlyFastMode ? 'Mengunggah Audio...' : 'Mengunggah audio pendukung...');
    const initialAudio = await uploadDirectWithApiKey({
      file: toWavFile(wavBlob, file.name),
      apiKey,
      onProgress: (pct) => onProgress(Math.round(35 + pct * 0.2)),
      onStatus: (s) => onStatus(s.replace(/Video/g, 'Audio')),
      signal,
    });
    uploadedAudioFileName = initialAudio.name;
    readyAudioFile = await waitDirectFileReady({ initialFile: initialAudio, apiKey, onProgress: () => undefined, onStatus, signal });
    onProgress(60);

    const chain = getDirectFallbackChain(initialModel);
    const prompt = buildSinglePassAuditPrompt({
      guidesText,
      durationSeconds,
      audioOnlyFastMode,
      auditorNotes: params.auditorNotes,
      learnedCorrections: params.stageCheckpoint?.audioText,
    });
    for (let i = 0; i < chain.length; i++) {
      const modelId = chain[i];
      const fallback = i > 0;
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      onStageChange?.(fallback ? 'fallback' : 'analyzing');
      if (fallback) onFallback?.(modelId);
      onStatus(fallback ? `Fallback ke ${getDirectModelLabel(modelId)}...` : `Menganalisis (${getDirectModelLabel(modelId)})...`);
      const buildContents = () => [{ role: 'user', parts: [
        { fileData: { fileUri: (audioOnlyFastMode ? readyAudioFile : readyFile)?.uri, mimeType: audioOnlyFastMode ? 'audio/wav' : (readyFile?.mimeType || file.type || 'video/mp4') } },
        ...(audioOnlyFastMode ? [] : [{ text: prompt }]),
        ...(audioOnlyFastMode ? [{ text: prompt }] : []),
      ] }];
      const call = (compactRetry: boolean) => callDirectGemini({
        apiKey,
        modelPresetId: modelId,
        contents: buildContents(),
        mediaResolution: audioOnlyFastMode ? undefined : 'LOW',
        processing: audioOnlyFastMode ? undefined : getDirectProcessingConfig(modelId, durationSeconds),
        responseMimeType: 'application/json',
        responseJsonSchema: PASS2_RESPONSE_SCHEMA,
        compactRetry,
        timeoutMs: 240_000,
        signal,
        onWaitProgress: (sec) => onStatus(`Single-Pass: menunggu respons Gemini ${sec} dtk...`),
        temperature: 0.1,
      });
      try {
        const rawText = await call(false);
        onProgress(95);
        logEvalTimer('Single-Pass', startedAt);
        onProgress(100);
        onStatus('Selesai');
        return { rawText, usedModel: modelId, didFallback: fallback };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const status = getAnalyzeErrorStatus(err);
        const code = err instanceof AnalyzeHttpError ? err.code : undefined;
        if (status === 401 || status === 403) throw err;
        if ((status === 429 || isDailyQuotaError(err)) && params.hasNextKey) throw err;
        if (code === 'truncated_json' || code === 'empty_response') {
          try {
            const rawText = await call(true);
            onProgress(95);
            logEvalTimer('Single-Pass', startedAt);
            onProgress(100);
            onStatus('Selesai');
            return { rawText, usedModel: modelId, didFallback: fallback };
          } catch (retryErr) {
            if (retryErr instanceof DOMException && retryErr.name === 'AbortError') throw retryErr;
            if (i < chain.length - 1) continue;
          }
        }
        if (isRetryableClientError(err) && i < chain.length - 1) continue;
        throw err;
      }
    }
    throw new AnalyzeHttpError('Server Gemini sedang sibuk pada seluruh model fallback.', 503, 'all_models_busy');
  } finally {
    for (const name of new Set([uploadedFileName, uploadedAudioFileName].filter(Boolean))) deleteDirectFile(apiKey, name);
  }
}

/*
 * Legacy multi-stage implementation is retained below for source compatibility;
 * the entry point above now uses the single-pass path.
 */
async function evaluateVideoDirectWithKeyLegacy(
  params: EvaluateVideoDirectParams & {
    hasNextKey?: boolean;
    stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string; transcribeFailed?: boolean; audioChunks?: Record<string, string> };
  }
): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    apiKey,
    file,
    initialModel,
    userPrompt,
    isolateVoice,
    durationSeconds,
    guides,
    onProgress,
    onStatus,
    onStageChange,
    onStageProgress,
    onFallback,
    signal,
  } = params;
  const audioOnlyFastMode = Boolean(params.audioOnlyFastMode);

  const guideImages = (guides || []).filter((g) => buildGuideImageParts([g]).length > 0);
  const guidesText =
    (params.guidesText || '').trim() ||
    (guides && guides.length > 0 ? buildBoundedGuidesText(guides) : '') ||
    userPrompt;
  // Stage 1-awal: klasifikasi generik panduan (teks/gambar) sebagai petunjuk Stage 3-5; final di Stage 6.
  const auditMode = classifyGuideAuditMode(guidesText, guideImages.length > 0);
  const stage = (n: 1 | 2 | 3 | 4 | 5 | 6 | 7, label: string, detail: string) => {
    onStageProgress?.(n, label, detail);
    onStatus(detail);
  };
  // Cache Stage 3-4/5 di luar loop fallback model: hasil yang sudah berhasil
  // dipakai ulang pada model berikutnya, tidak pernah diulang hanya karena fallback.
  const stageCheckpoint = params.stageCheckpoint ?? {};
  if (audioOnlyFastMode) stageCheckpoint.visualText = EMPTY_VISUAL_NOTE;
  let cachedVisualText = stageCheckpoint.visualText || '';
  let cachedAudioText = stageCheckpoint.audioText || '';
  // Di luar loop fallback model: Stage 3-4 yang sudah sukses ATAU sudah degradasi
  // (semua model gagal -> EMPTY_VISUAL_NOTE) tidak pernah dijalankan ulang.
  let visualFallbackResult = stageCheckpoint.visualText || '';
  let stage3Exhausted = Boolean(visualFallbackResult);
  const syncStageCacheFromCheckpoint = (): void => {
    if (stageCheckpoint.visualText) {
      cachedVisualText = stageCheckpoint.visualText;
      visualFallbackResult = stageCheckpoint.visualText;
      stage3Exhausted = true;
    }
    if (stageCheckpoint.audioText) cachedAudioText = stageCheckpoint.audioText;
    if (stage3Exhausted && visualFallbackResult) {
      cachedVisualText = visualFallbackResult;
      stageCheckpoint.visualText = visualFallbackResult;
    } else if (cachedVisualText) {
      stageCheckpoint.visualText = cachedVisualText;
    }
    if (cachedAudioText) stageCheckpoint.audioText = cachedAudioText;
    if (params.stageCheckpoint) {
      if (cachedVisualText) params.stageCheckpoint.visualText = cachedVisualText;
      if (cachedAudioText) params.stageCheckpoint.audioText = cachedAudioText;
    }
  };
  syncStageCacheFromCheckpoint();
  // Stage aktif terakhir (3-6 dari generateDirectContent) agar status retry backoff
  // tetap ter-update via onStageProgress, bukan hanya teks status.
  const activeStage: { n: 1 | 2 | 3 | 4 | 5 | 6 | 7; label: string } = cachedAudioText
    ? { n: 6, label: 'Cross-check kesesuaian skrip' }
    : cachedVisualText
      ? { n: 5, label: 'Transkripsi audio-only' }
      : { n: 3, label: 'Observasi visual & gerakan' };
  const trackedOnStageProgress: StageProgressCallback = (n, label, detail) => {
    activeStage.n = n;
    activeStage.label = label;
    onStageProgress?.(n, label, detail);
  };

  // Stage 1: checklist skrip dibangun dari guidesText + panduan gambar (diaudit reasoning-first pada Stage 6).
  stage(
    1,
    'Menyusun checklist skrip',
    `Memetakan poin wajib dari panduan (${guidesText.length} karakter, mode petunjuk: ${auditMode}${guideImages.length > 0 ? `, ${guideImages.length} panduan gambar` : ''})...`
  );
  onProgress(4);
  onStageChange?.('uploading');

  let uploadedFileName: string | undefined;
  let uploadedAudioFileName: string | undefined;

  try {
    // Stage 2a: unggah video (fileUri). Pakai hasil prefetch bila tersedia untuk key & file yang sama.
    // Mode Cepat: unggah MP4 penuh dilewati — hanya WAV audio (Stage 2b) yang diunggah.
    let readyFile: UploadedGeminiFile;
    if (audioOnlyFastMode) {
      stage(2, 'Mengunggah video & audio', 'Mode Cepat: unggah video penuh dilewati, fokus ke suara...');
      readyFile = { name: '', uri: '', mimeType: file.type || 'video/mp4' };
    } else {
      stage(2, 'Mengunggah video & audio', 'Mengunggah Video...');
      const prefetched = params.prefetchedUpload;
      let initialFile: UploadedGeminiFile;
      if (
        prefetched?.initialFile &&
        prefetched.directApiKey === apiKey &&
        prefetched.filteredFile === file
      ) {
        initialFile = prefetched.initialFile;
        prefetched.consumed = true;
      } else {
        initialFile = await uploadDirectWithApiKey({
          file,
          apiKey,
          onProgress: (pct) => onProgress(Math.round(4 + pct * 0.35)),
          onStatus,
          signal,
        });
      }
      uploadedFileName = initialFile.name;

      readyFile = await waitDirectFileReady({
        initialFile,
        apiKey,
        onProgress: (pct) => onProgress(Math.round(18 + Math.max(0, pct - 42) * 0.25)),
        onStatus,
        signal,
      });
    }

    // Stage 2b: ekstrak WAV 16kHz murni lalu unggah (audioFileUri); gagal ekstrak -> audio dari video.
    // Dilewati hanya bila Stage 1 mendeteksi visual_inspection; roleplay/hybrid tetap mengekstrak WAV.
    let readyAudioFile = readyFile;
    if (auditMode === 'visual_inspection' && !audioOnlyFastMode) {
      stage(2, 'Mengunggah video & audio', 'Ekstraksi audio WAV dilewati untuk mode visual_inspection...');
    } else {
      try {
        stage(2, 'Mengunggah video & audio', 'Mengekstrak audio WAV 16 kHz dari video...');
        const wavBlob = await getCachedFullWav16kBlob(file);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        stage(2, 'Mengunggah video & audio', 'Mengunggah Audio...');
        const initialAudio = await uploadDirectWithApiKey({
          file: toWavFile(wavBlob, file.name),
          apiKey,
          onProgress: (pct) => onProgress(Math.round(29 + pct * 0.35)),
          onStatus: (s) => onStatus(s.replace(/Video/g, 'Audio')),
          signal,
        });
        uploadedAudioFileName = initialAudio.name;
        readyAudioFile = await waitDirectFileReady({
          initialFile: initialAudio,
          apiKey,
          onProgress: (pct) => onProgress(Math.round(43 + Math.max(0, pct - 42) * 0.25)),
          onStatus: (s) => onStatus(s.replace(/Video/g, 'Audio')),
          signal,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        onStatus('Audio murni gagal diekstrak; memakai audio dari video...');
        readyAudioFile = readyFile;
      }
    }
    onProgress(54);

    const chain = getDirectFallbackChain(initialModel);

    for (let i = 0; i < chain.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const modelId = chain[i];
      const modelLabel = getDirectModelLabel(modelId);
      const isFallbackStep = i > 0;

      onStageChange?.(isFallbackStep ? 'fallback' : 'analyzing');
      if (isFallbackStep) {
        onFallback?.(modelId);
      }
      onStatus(isFallbackStep ? `Fallback ke ${modelLabel}...` : `Menganalisis (${modelLabel})...`);
      onProgress(54);
      syncStageCacheFromCheckpoint();

      try {
        const rawText = await generateDirectContent({
          apiKey,
          fileUri: readyFile.uri!,
          mimeType: readyFile.mimeType || file.type || 'video/mp4',
          audioFileUri: readyAudioFile.uri!,
          audioMimeType: readyAudioFile.mimeType || 'audio/wav',
          sourceFile: file,
          modelPresetId: modelId,
          userPrompt: userPrompt,
          guidesText,
          guideImages,
          auditMode,
          auditorNotes: params.auditorNotes,
          isolateVoice,
          audioOnlyFastMode,
          durationSeconds,
          compactRetry: false,
          thinkingLevel: undefined,
          stageCheckpoint,
          onStatus,
          onProgress,
          onStageProgress: trackedOnStageProgress,
          signal,
        });
        syncStageCacheFromCheckpoint();
        onProgress(100);
        onStatus('Selesai');
        return { rawText, usedModel: modelId, didFallback: isFallbackStep };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        // Stage 3-4/5 yang sempat berhasil sebelum kegagalan ini tetap tersimpan untuk model berikutnya.
        syncStageCacheFromCheckpoint();

        const status = getAnalyzeErrorStatus(err);
        const code = err instanceof AnalyzeHttpError ? err.code : undefined;

        if (status === 401 || status === 403) {
          throw new AnalyzeHttpError(
            `API Key tidak valid atau akses ditolak (Error ${status}). Periksa Gemini API Key Anda di menu Settings > Konfigurasi API Key.`,
            status,
            code
          );
        }
        if (status === 400) {
          // 400 pada satu model (mis. fitur ditolak) tidak membunuh video:
          // cache penolakan mediaProcessing model ini, lalu rotasi ke model berikutnya.
          rejectedApiFeatures.add(`${getDirectModelSpec(modelId).apiModel}:processing`);
          if (i < chain.length - 1) continue;
          const detail = maskApiKeysInText(
            err instanceof Error ? err.message : String(err || ''),
            [apiKey]
          );
          throw new AnalyzeHttpError(
            detail || `Permintaan ditolak oleh Gemini (Error 400).`,
            400,
            code
          );
        }

        // Kuota key ini habis (429 persisten sudah di-retry backoff per panggilan): langsung
        // rotasi oleh wrapper, jangan buang sisa rantai model + countdown 60 dtk pada key sama.
        if ((status === 429 || isDailyQuotaError(err)) && params.hasNextKey) {
          throw err;
        }

        const rawMsg = err instanceof Error ? err.message : String(err || '');
        if (
          code === 'truncated_json' ||
          code === 'empty_response' ||
          rawMsg.includes('truncated_json') ||
          rawMsg.includes('empty_response')
        ) {
          try {
            onStageChange?.('fallback');
            onStatus(`Meringkas output ${modelLabel}...`);
            onProgress(86);
            const compactText = await generateDirectContent({
              apiKey,
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              audioFileUri: readyAudioFile.uri!,
              audioMimeType: readyAudioFile.mimeType || 'audio/wav',
              sourceFile: file,
              modelPresetId: modelId,
              userPrompt: userPrompt,
              guidesText,
              guideImages,
              auditMode,
              auditorNotes: params.auditorNotes,
              isolateVoice,
              audioOnlyFastMode,
              durationSeconds,
              compactRetry: true,
              thinkingLevel: undefined,
              stageCheckpoint,
              onStatus,
              onProgress,
              onStageProgress: trackedOnStageProgress,
              signal,
            });
            syncStageCacheFromCheckpoint();
            onProgress(100);
            onStatus('Selesai');
            return { rawText: compactText, usedModel: modelId, didFallback: isFallbackStep };
          } catch (compactErr) {
            if (compactErr instanceof DOMException && compactErr.name === 'AbortError') {
              throw compactErr;
            }
            syncStageCacheFromCheckpoint();
            if (i < chain.length - 1) continue;
          }
        }

        // Stage 3-4 sudah mencoba seluruh rantai di dalam generateDirectContent;
        // bila masih ada model luar berikutnya, rotasi (checkpoint audio tersimpan
        // membuat percobaan berikutnya murah), jangan abort seluruh video di sini.
        if (code === 'stage3_retry_exhausted' && i < chain.length - 1) {
          // Tandai habis di luar loop: iterasi berikutnya langsung Stage 5/6 dari
          // transkrip, tidak mengulang observasi visual yang sudah pasti gagal.
          stage3Exhausted = true;
          visualFallbackResult = EMPTY_VISUAL_NOTE;
          cachedVisualText = EMPTY_VISUAL_NOTE;
          stageCheckpoint.visualText = EMPTY_VISUAL_NOTE;
          continue;
        }

        if (isRetryableClientError(err)) {
          if (i < chain.length - 1) continue;
        } else {
          throw err;
        }
      }
    }

    const lowestModelId = chain[chain.length - 1] || 'gemini-3.6-flash';
    const lowestLabel = getDirectModelLabel(lowestModelId);
    throw new AnalyzeHttpError(
      `Server Gemini sedang sibuk / antre tinggi (503) pada seluruh model termasuk ${lowestLabel}. Silakan coba lagi beberapa saat.`,
      503,
      'all_models_busy'
    );
  } finally {
    for (const name of new Set([uploadedFileName, uploadedAudioFileName].filter(Boolean))) {
      deleteDirectFile(apiKey, name);
    }
  }
}

/**
 * Rotasi multi-key Gemini: coba tiap key tersimpan berurutan. Bila satu key kena 429 persisten
 * (backoff per panggilan di evaluateVideoDirectWithKey sudah habis) atau ditolak (401/403), lanjut ke
 * key berikut — seluruh alur diulang sehingga video/audio otomatis di-upload ulang karena fileUri
 * Gemini terikat proyek/key asal upload.
 */
async function evaluateVideoDirect(
  params: EvaluateVideoDirectParams
): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const rawKeys = parseGeminiApiKeys(params.apiKey);
  if (rawKeys.length === 0) {
    throw new Error('Gemini API Key belum diatur. Isi di Settings > Konfigurasi API Key.');
  }
  // Prioritaskan key berstatus 'ready' terlebih dahulu agar tidak membuang waktu upload
  // pada key yang sudah 429/401/403 di sesi ini (tetap mencoba seluruh key bila semua bermasalah).
  const statusMap = readKeyStatusMap();
  const keys = [...rawKeys].sort((a, b) => {
    const rank = (k: string) => {
      const st = statusMap[hashGeminiKey(k)]?.status;
      if (!st || st === 'ready') return 0;
      if (st === 'rate_limited') return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });
  const stageCheckpoint: { visualText?: string; audioText?: string; visionTelemetry?: string; transcribeFailed?: boolean; audioChunks?: Record<string, string> } = {};
  for (let ki = 0; ki < keys.length; ki++) {
    try {
      return await evaluateVideoDirectWithKey({
        ...params,
        apiKey: keys[ki],
        hasNextKey: ki < keys.length - 1,
        stageCheckpoint,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (err instanceof Error) err.message = maskApiKeysInText(err.message, keys);
      const errStatus = getAnalyzeErrorStatus(err);
      recordGeminiKeyError(keys[ki], errStatus, err);
      const isQuota = errStatus === 429 || isDailyQuotaError(err);
      const isAuthError = errStatus === 401 || errStatus === 403;
      if ((!isQuota && !isAuthError) || ki >= keys.length - 1) throw err;
      const msg = isAuthError
        ? `Key #${ki + 1} ditolak (${errStatus}), beralih ke Key #${ki + 2}...`
        : `Kuota Key #${ki + 1} penuh, beralih ke Key #${ki + 2}...`;
      params.onStatus(msg);
      params.onStageProgress?.(2, 'Mengunggah video & audio', msg);
    }
  }
  throw new Error(
    'Semua API Key gagal atau habis kuotanya (429/401/403). Periksa kembali daftar key di Settings > Konfigurasi API Key.'
  );
}

/**
 * Entry evaluasi client: pakai jalur direct BYOK bila API key pribadi ada, selain itu jalur server
 * (Stage 1-2 upload resumable/server lalu Pass 1+2 via SSE). Rantai fallback model sama dengan direct.
 * @returns { rawText, usedModel, didFallback }; membersihkan file Gemini di blok finally.
 */
export async function evaluateVideoViaServer(params: {
  file: File;
  selectedModel: string;
  initialModel: string;
  userPrompt: string;
  isolateVoice?: boolean;
  audioOnlyFastMode?: boolean;
  durationSeconds?: number | null;
  guides?: GuideItem[];
  guidesText?: string;
  auditorNotes?: string;
  thinkingLevel?: ThinkingLevelOverride;
  prefetchedUpload?: PrefetchedVideoUpload;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
  onStageProgress?: StageProgressCallback;
  onFallback?: (modelId: string) => void;
  signal?: AbortSignal;
}): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    file,
    userPrompt,
    isolateVoice = true,
    audioOnlyFastMode = false,
    durationSeconds,
    guides,
    onProgress,
    onStatus,
    onStageChange,
    onStageProgress,
    onFallback,
    signal,
  } = params;
  // Selalu Otomatis: mulai dari Helium lalu Hydrogen -> 3.8 Flash -> 3.6 Flash,
  // mengabaikan model manual lama apa pun yang diteruskan pemanggil.
  const initialModel = HELIUM_MODEL_ID;

  const customApiKey = getCustomStoredApiKey();
  if (customApiKey) {
    return evaluateVideoDirect({
      apiKey: customApiKey,
      file,
      initialModel,
      userPrompt,
      isolateVoice,
      audioOnlyFastMode,
      durationSeconds,
      guides,
      guidesText: params.guidesText,
      auditorNotes: params.auditorNotes,
      thinkingLevel: undefined,
      prefetchedUpload: params.prefetchedUpload,
      onProgress,
      onStatus,
      onStageChange,
      onStageProgress,
      onFallback,
      signal,
    });
  }

  onStatus('Mengunggah Video...');
  onStageChange?.('uploading');

  let uploadedFileName: string | undefined;

  try {
    const prefetched = params.prefetchedUpload;
    let initialFile: UploadedGeminiFile;
    if (
      prefetched?.initialFile &&
      !prefetched.directApiKey &&
      prefetched.filteredFile === file
    ) {
      initialFile = prefetched.initialFile;
      prefetched.consumed = true;
    } else {
      initialFile = await uploadResumableToGemini({
        file,
        onProgress,
        onStatus,
        signal,
      });
    }
    uploadedFileName = initialFile.name;

    const readyFile = await waitForGeminiFileReady({
      initialFile,
      onProgress,
      onStatus,
      signal,
    });

    const chain = getDirectFallbackChain(initialModel);
    let lastErrorMessage = '';

    for (let i = 0; i < chain.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const modelId = chain[i];
      const modelLabel = getDirectModelLabel(modelId);
      const isFallbackStep = i > 0;

      onStageChange?.(isFallbackStep ? 'fallback' : 'analyzing');
      if (isFallbackStep) {
        onFallback?.(modelId);
      }
      onStatus(isFallbackStep ? `Fallback ke ${modelLabel}...` : `Menganalisis (${modelLabel})...`);
      onProgress(90);

      try {
        const rawText = await executeWithModelBackoffRetry({
          attemptFn: () =>
            streamModelAnalysis({
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              modelPresetId: modelId,
              userPrompt: userPrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: false,
              thinkingLevel: undefined,
              onProgress,
              onStatus,
              signal,
            }),
          modelLabel,
          onStatus,
          signal,
        });
        onProgress(100);
        onStatus('Selesai');
        return { rawText, usedModel: modelId, didFallback: isFallbackStep };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;

        const status = getAnalyzeErrorStatus(err);
        const code = err instanceof AnalyzeHttpError ? err.code : undefined;

        if (status === 401 || status === 403) {
          throw new AnalyzeHttpError(
            `API Key tidak valid atau akses ditolak (Error ${status}). Periksa Gemini API Key Anda di menu Settings > Konfigurasi API Key.`,
            status,
            code
          );
        }
        if (status === 400) {
          const detail = maskApiKeysInText(err instanceof Error ? err.message : String(err || ''));
          throw new AnalyzeHttpError(
            detail || `Permintaan ditolak oleh Gemini (Error 400).`,
            400,
            code
          );
        }

        const rawMsg = err instanceof Error ? err.message : String(err || '');

        if (
          code === 'truncated_json' ||
          code === 'empty_response' ||
          rawMsg.includes('truncated_json') ||
          rawMsg.includes('empty_response')
        ) {
          try {
            onStageChange?.('fallback');
            onStatus(`Meringkas output ${modelLabel}...`);
            onProgress(92);
            const compactText = await streamModelAnalysis({
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              modelPresetId: modelId,
              userPrompt: userPrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: true,
              thinkingLevel: undefined,
              onProgress,
              onStatus,
              signal,
            });
            onProgress(100);
            onStatus('Selesai');
            return { rawText: compactText, usedModel: modelId, didFallback: isFallbackStep };
          } catch (compactErr) {
            if (compactErr instanceof DOMException && compactErr.name === 'AbortError') {
              throw compactErr;
            }
            if (i < chain.length - 1) {
              continue;
            }
          }
        }

        if (isRetryableClientError(err)) {
          lastErrorMessage =
            status === 429 || status === 503
              ? `Model ${modelLabel} sedang sibuk / kuota penuh (${status}).`
              : `Koneksi/waktu analisis ${modelLabel} terputus (${status || 'timeout'}).`;
          if (i < chain.length - 1) {
            continue;
          }

          const cooldownSec = status === 429 || status === 503 ? 60 : 8;
          onStageChange?.('fallback');
          for (let sec = cooldownSec; sec > 0; sec--) {
            onStatus(
              cooldownSec > 10
                ? `Kuota penuh (${status}), cooldown ${sec} dtk...`
                : `Koneksi sibuk, mencoba ulang ${sec} dtk...`
            );
            onProgress(90);
            await abortableDelay(1000, signal);
          }

          onStatus(`Mencoba ulang ${modelLabel}...`);
          onProgress(95);
          const retryText = await streamModelAnalysis({
            fileUri: readyFile.uri!,
            mimeType: readyFile.mimeType || file.type || 'video/mp4',
            modelPresetId: modelId,
            userPrompt: userPrompt,
            isolateVoice,
            durationSeconds,
            compactRetry: true,
            thinkingLevel: undefined,
            onProgress,
            onStatus,
            signal,
          });
          onProgress(100);
          onStatus('Selesai');
          return { rawText: retryText, usedModel: modelId, didFallback: true };
        }

        throw err;
      }
    }

    throw new Error(lastErrorMessage || 'Gagal mengevaluasi video.');
  } finally {
    if (uploadedFileName) {
      void fetch('/api/evaluate/file-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiKeyHeaders() },
        body: JSON.stringify({ name: uploadedFileName }),
        keepalive: true,
      }).catch(() => {});
    }
  }
}

type QueuePrefetchOutcome =
  | { ok: true; upload: PrefetchedVideoUpload }
  | { ok: false; error: unknown };

/**
 * Prefetch single-slot untuk video antrean berikutnya: baca durasi (bila belum),
 * saring audio di browser, lalu unggah file (server resumable atau BYOK direct)
 * selagi video aktif masih menjalani fase analisis. Melempar AbortError bila dibatalkan.
 */
async function buildPrefetchedVideoUpload(params: {
  file: File;
  durationSeconds: number | null;
  isolateVoice: boolean;
  alreadyFiltered?: boolean;
  signal?: AbortSignal;
  onStatus: (status: string) => void;
  onDurationResolved?: (durationSeconds: number | null) => void;
}): Promise<PrefetchedVideoUpload> {
  const { file, isolateVoice, alreadyFiltered, signal, onStatus, onDurationResolved } = params;
  let dur = params.durationSeconds;
  if (dur === null) {
    dur = await getVideoDurationSeconds(file);
    onDurationResolved?.(dur);
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let filteredFile = file;
  if (isolateVoice && !alreadyFiltered) {
    filteredFile = await preprocessVideoVocalFilter(file, onStatus, signal, dur);
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const customApiKey = getCustomStoredApiKey();
  if (customApiKey) {
    const keys = parseGeminiApiKeys(customApiKey);
    if (keys.length === 0) {
      return { sourceFile: file, filteredFile, durationSeconds: dur };
    }
    const apiKey = keys[0];
    const initialFile = await uploadDirectWithApiKey({
      file: filteredFile,
      apiKey,
      onProgress: () => {},
      onStatus,
      signal,
    });
    return {
      sourceFile: file,
      filteredFile,
      durationSeconds: dur,
      initialFile,
      uploadedFileName: initialFile.name,
      directApiKey: apiKey,
    };
  }

  const initialFile = await uploadResumableToGemini({
    file: filteredFile,
    onProgress: () => {},
    onStatus,
    signal,
  });
  return {
    sourceFile: file,
    filteredFile,
    durationSeconds: dur,
    initialFile,
    uploadedFileName: initialFile.name,
  };
}

/**
 * Hapus upload prefetch yang tidak terpakai (belum `consumed`) lewat direct delete atau file-delete server.
 * Best-effort; menandai upload sudah dikonsumsi agar tidak dihapus dua kali.
 */
function cleanupUnusedPrefetchedUpload(upload: PrefetchedVideoUpload | null | undefined): void {
  if (!upload || upload.consumed || !upload.uploadedFileName) return;
  upload.consumed = true;
  if (upload.directApiKey) {
    deleteDirectFile(upload.directApiKey, upload.uploadedFileName);
    return;
  }
  void fetch('/api/evaluate/file-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiKeyHeaders() },
    body: JSON.stringify({ name: upload.uploadedFileName }),
    keepalive: true,
  }).catch(() => {});
}

export interface EvaluatableQueueItem {
  id: string;
  file?: File;
  name: string;
  durationSeconds: number | null;
  alreadyFiltered?: boolean;
  status?: string;
  statusDetail?: string;
  progress?: number;
  stage?: number;
  auditMode?: string;
  result?: unknown;
  error?: string;
}

/**
 * Runner antrean evaluasi dengan prefetch single-slot (maksimal 1 video di depan):
 * saat video N masuk fase analisis (termasuk Pass 2), video N+1 mulai disaring audionya
 * dan diunggah bersamaan. Upload hasil prefetch dipakai ulang saat giliran N+1 tiba,
 * sehingga tidak ada upload ganda. Jeda antar-video tetap dipertahankan agar panggilan
 * analyze Gemini tidak berdekatan (menghindari 429), dan error tiap video terisolasi.
 */
export async function runVideoEvaluationQueue<T extends EvaluatableQueueItem>(params: {
  items: T[];
  selectedModel: string;
  thinkingLevel?: ThinkingLevelOverride;
  isolateVoice: boolean;
  audioOnlyFastMode?: boolean;
  combinedGuidesText: string;
  guides: GuideItem[];
  staffUnit?: string;
  selectedRole?: string;
  auditorNotes?: string;
  signal?: AbortSignal;
  updateItem: (id: string, patch: Partial<T>) => void;
  onActiveIndexChange?: (index: number) => void;
  onItemDone?: (
    index: number,
    item: T,
    result: { rawText: string; usedModel: string; didFallback: boolean }
  ) => void;
  onItemError?: (item: T, message: string) => void;
  onItemAborted?: (item: T) => void;
  interVideoDelayMs?: number;
}): Promise<void> {
  const {
    items,
    isolateVoice,
    audioOnlyFastMode = false,
    combinedGuidesText,
    guides,
    staffUnit,
    selectedRole,
    auditorNotes,
    signal,
    updateItem,
    onActiveIndexChange,
    onItemDone,
    onItemError,
    onItemAborted,
  } = params;
  const interVideoDelayMs = params.interVideoDelayMs ?? 10_000;
  const hintAuditMode = classifyGuideAuditMode(
    combinedGuidesText,
    guides.some((g) => buildGuideImageParts([g]).length > 0)
  );

  const isEligible = (item: T | undefined): item is T => {
    if (!item || !item.file) return false;
    return !(item.status === 'done' && item.result);
  };

  const patchItem = (id: string, patch: Partial<EvaluatableQueueItem>) => {
    updateItem(id, patch as Partial<T>);
  };

  // Antrean kerja: kegagalan transient (503/429/timeout per-video) ditambahkan
  // ke belakang antrean ini untuk 1x ulang otomatis setelah antrean utama habis.
  const queueEntries: Array<{ item: T; idx: number }> = items.map((item, idx) => ({ item, idx }));
  const requeueCounts = new Map<string, number>();
  let retryCooldownDone = false;

  const tryRequeueTransient = (item: T, idx: number): boolean => {
    const retryCount = requeueCounts.get(item.id) ?? 0;
    if (retryCount >= 1) return false;
    requeueCounts.set(item.id, retryCount + 1);
    queueEntries.push({ item, idx });
    patchItem(item.id, {
      status: 'Menunggu giliran ulang otomatis...',
      statusDetail: 'Menunggu giliran ulang otomatis...',
      error: undefined,
    });
    return true;
  };

  type PrefetchSlot = { itemId: string; outcome: Promise<QueuePrefetchOutcome> };
  const prefetchRef: { current: PrefetchSlot | null } = { current: null };

  const startPrefetch = (fromIndex: number) => {
    if (audioOnlyFastMode || prefetchRef.current || signal?.aborted) return;
    let nextIndex = fromIndex;
    while (nextIndex < queueEntries.length && !isEligible(queueEntries[nextIndex].item)) nextIndex++;
    if (nextIndex >= queueEntries.length) return;
    const nextItem = queueEntries[nextIndex].item;
    const nextFile = nextItem.file;
    if (!nextFile) return;
    const itemId = nextItem.id;
    // Prefetch berjalan di latar belakang: matikan callback progres/status unggahan
    // agar tidak pernah menimpa label atau progress bar video yang sedang aktif.
    const prefetchNoise = () => {};
    const outcome = buildPrefetchedVideoUpload({
      file: nextFile,
      durationSeconds: nextItem.durationSeconds,
      isolateVoice,
      alreadyFiltered: nextItem.alreadyFiltered,
      signal,
      onStatus: prefetchNoise,
      onDurationResolved: (dur) => patchItem(itemId, { durationSeconds: dur }),
    })
      .then((upload): QueuePrefetchOutcome => ({ ok: true, upload }))
      .catch((error): QueuePrefetchOutcome => ({ ok: false, error }));
    prefetchRef.current = { itemId, outcome };
  };

  try {
    for (let qPos = 0; qPos < queueEntries.length; qPos++) {
      if (signal?.aborted) break;
      const { item, idx } = queueEntries[qPos];
      if (!isEligible(item)) continue;
      // Jeda 15 dtk sekali saja sebelum pass ulang otomatis dimulai.
      if (qPos >= items.length && !retryCooldownDone) {
        retryCooldownDone = true;
        try {
          for (let sec = 15; sec > 0; sec--) {
            if (signal?.aborted) break;
            const pendingRetryItems = queueEntries.slice(items.length);
            for (const entry of pendingRetryItems) {
              patchItem(entry.item.id, { statusDetail: `Jeda antrean ${sec} dtk...` });
            }
            await abortableDelay(1000, signal);
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') break;
          throw err;
        }
        if (signal?.aborted) break;
      }
      const itemFile = item.file!;
      onActiveIndexChange?.(idx);

      let currentPrefetched: PrefetchedVideoUpload | undefined;
      // Deadline keras per-video 4 menit: controller ini terhubung ke signal antrean
      // dan selalu dibersihkan di finally, sehingga satu video tidak bisa menggantung antrean.
      const itemController = new AbortController();
      const itemSignal = itemController.signal;
      let itemTimedOut = false;
      const onQueueAbort = () => itemController.abort(signal?.reason);
      if (signal?.aborted) {
        itemController.abort(signal.reason);
      } else {
        signal?.addEventListener('abort', onQueueAbort, { once: true });
      }
      const itemDeadlineTimer = window.setTimeout(() => {
        itemTimedOut = true;
        itemController.abort();
      }, 240_000);
      let lastStageLabel = 'Inisialisasi';
      let lastStatusDetail = 'Memulai evaluasi...';
      const buildItemTimeoutMessage = () =>
        'Evaluasi melewati batas waktu 4 menit — lanjut ke video berikutnya.';

      try {
        // Pastikan durasi sudah terbaca untuk routing Auto
        let dur = item.durationSeconds;
        if (dur === null) {
          dur = await getVideoDurationSeconds(itemFile);
          patchItem(item.id, { durationSeconds: dur });
        }

        // Selalu Otomatis untuk setiap video: mulai dari Helium, abaikan pilihan lama.
        const initialModel = HELIUM_MODEL_ID;

        patchItem(item.id, {
          status: 'uploading',
          statusDetail:
            isolateVoice && !item.alreadyFiltered
              ? 'Menyaring suara latar...'
              : audioOnlyFastMode
                ? 'Menyiapkan suara...'
                : 'Mengunggah Video...',
          progress: 0,
          stage: undefined,
          auditMode: hintAuditMode,
          error: undefined,
        });

        const onStatus = (detail: string) => {
          lastStatusDetail = detail;
          patchItem(item.id, { statusDetail: detail });
        };
        let maxPct = 0;
        const onProgress = (pct: number) => {
          maxPct = Math.max(maxPct, Math.min(100, Math.round(pct)));
          patchItem(item.id, { progress: maxPct });
        };

        // Ambil prefetch milik item ini bila ada; jika gagal, lanjutkan alur normal
        // (error tetap terisolasi pada video ini saat gilirannya tiba).
        const pendingSlot = prefetchRef.current;
        if (pendingSlot && pendingSlot.itemId === item.id) {
          prefetchRef.current = null;
          // Balapan dengan signal per-video agar deadline 4 menit tetap berlaku
          // meskipun prefetch (yang memakai signal antrean) belum selesai.
          const outcome = await Promise.race([
            pendingSlot.outcome,
            new Promise<never>((_resolve, reject) => {
              const rejectOnAbort = () =>
                reject(
                  itemTimedOut
                    ? new Error(buildItemTimeoutMessage())
                    : new DOMException('Aborted', 'AbortError')
                );
              if (itemSignal.aborted) rejectOnAbort();
              else itemSignal.addEventListener('abort', rejectOnAbort, { once: true });
            }),
          ]);
          if (outcome.ok) {
            currentPrefetched = outcome.upload;
          } else if (outcome.error instanceof DOMException && outcome.error.name === 'AbortError') {
            throw outcome.error;
          }
        }

        let fileForUpload: File;
        if (currentPrefetched) {
          fileForUpload = currentPrefetched.filteredFile;
          if (dur === null && currentPrefetched.durationSeconds !== null) {
            dur = currentPrefetched.durationSeconds;
            patchItem(item.id, { durationSeconds: dur });
          }
        } else {
          fileForUpload =
            isolateVoice && !item.alreadyFiltered
              ? await preprocessVideoVocalFilter(itemFile, onStatus, itemSignal, dur)
              : itemFile;
        }
        if (itemSignal.aborted) {
          if (itemTimedOut && !signal?.aborted) throw new Error(buildItemTimeoutMessage());
          throw new DOMException('Aborted', 'AbortError');
        }

        const userPrompt = [
          `File Video: ${item.name}`,
          staffUnit?.trim() ? `Staff & Unit: ${staffUnit.trim()}` : '',
          selectedRole && selectedRole !== 'Auto (Deteksi AI)' ? `Peran Roleplay: ${selectedRole}` : '',
          dur ? `Durasi Video: ${formatDuration(dur)} (${Math.round(dur)} detik)` : '',
          '',
          'KUMPULAN PANDUAN / SKRIP ROLEPLAY MINGGU INI:',
          combinedGuidesText,
        ]
          .filter(Boolean)
          .join('\n');

        let prefetchStarted = false;
        const maybeStartPrefetch = () => {
          if (prefetchStarted) return;
          prefetchStarted = true;
          startPrefetch(qPos + 1);
        };

        const evalResult = await evaluateVideoViaServer({
          file: fileForUpload,
          selectedModel: 'auto',
          initialModel,
          userPrompt,
          isolateVoice,
          audioOnlyFastMode,
          durationSeconds: dur,
          guides,
          auditorNotes: auditorNotes?.trim() || undefined,
          thinkingLevel: undefined,
          prefetchedUpload: currentPrefetched,
          onProgress,
          onStatus,
          onStageChange: (stage) => {
            patchItem(item.id, {
              status: stage === 'uploading' ? 'uploading' : stage === 'fallback' ? 'fallback' : 'analyzing',
            });
            if (stage === 'analyzing') maybeStartPrefetch();
          },
          onStageProgress: (stage, label, detail) => {
            lastStageLabel = `Tahap ${stage} (${label})`;
            if (detail) lastStatusDetail = detail;
            patchItem(item.id, { stage });
          },
          onFallback: () => patchItem(item.id, { status: 'fallback' }),
          signal: itemSignal,
        });

        onItemDone?.(idx, item, evalResult);
      } catch (err) {
        if (itemTimedOut && !signal?.aborted) {
          if (tryRequeueTransient(item, idx)) {
            continue;
          }
          const timeoutMsg = buildItemTimeoutMessage();
          patchItem(item.id, {
            status: 'error',
            statusDetail: 'Waktu Habis',
            error: timeoutMsg,
          });
          onItemError?.(item, timeoutMsg);
          continue;
        }
        if (err instanceof DOMException && err.name === 'AbortError') {
          patchItem(item.id, {
            status: 'error',
            statusDetail: 'Dihentikan',
            error: 'Analisis dihentikan oleh pengguna.',
          });
          onItemAborted?.(item);
          break;
        }
        const rawMsg = err instanceof Error ? err.message : 'Terjadi kesalahan saat mengevaluasi video.';
        const lowerMsg = rawMsg.toLowerCase();
        const errStatus = getAnalyzeErrorStatus(err);
        const isTransientRequeueError =
          errStatus === 503 ||
          errStatus === 429 ||
          lowerMsg.includes('high demand') ||
          lowerMsg.includes('"code": 503') ||
          lowerMsg.includes('"code": 429') ||
          lowerMsg.includes('unavailable') ||
          lowerMsg.includes('resource_exhausted') ||
          lowerMsg.includes('quota exceeded');
        if (!(isTransientRequeueError && tryRequeueTransient(item, idx))) {
          let msg = rawMsg;
          if (errStatus === 503 || lowerMsg.includes('high demand') || lowerMsg.includes('"code": 503') || lowerMsg.includes('unavailable')) {
            msg = 'Server Gemini sedang sibuk / antre tinggi (503). Ini gangguan sementara dari Google — coba lagi beberapa menit lagi.';
          } else if (errStatus === 429 || lowerMsg.includes('"code": 429') || lowerMsg.includes('resource_exhausted') || lowerMsg.includes('quota exceeded')) {
            msg = 'Kuota atau batas permintaan Gemini API penuh sementara (429). Tunggu sebentar atau gunakan API key cadangan.';
          } else if (errStatus === 413 || lowerMsg.includes('content too large') || lowerMsg.includes('payload too large')) {
            msg = 'Ukuran potongan file/audio melebihi batas server (413). Kompres video atau coba lagi.';
          } else if (errStatus === 500 || errStatus === 502 || errStatus === 504) {
            msg = `Terjadi gangguan sementara pada server Gemini (${errStatus}). Silakan coba lagi beberapa saat.`;
          } else if ((errStatus === 401 || errStatus === 403) && !lowerMsg.includes('api key tidak valid')) {
            msg = `API Key tidak valid atau akses ditolak (${errStatus}). Periksa konfigurasi API Key di menu Settings.`;
          }
          patchItem(item.id, { status: 'error', statusDetail: 'Gagal', error: msg });
          onItemError?.(item, msg);
        }
      } finally {
        window.clearTimeout(itemDeadlineTimer);
        signal?.removeEventListener('abort', onQueueAbort);
        cleanupUnusedPrefetchedUpload(currentPrefetched);
      }

      // Jeda wajib antar-video agar panggilan analyze Gemini tidak berdekatan (cegah 429)
      if (qPos < queueEntries.length - 1 && !signal?.aborted && interVideoDelayMs > 0) {
        const nextItem = queueEntries[qPos + 1]?.item;
        const waitSec = Math.max(1, Math.ceil(interVideoDelayMs / 1000));
        try {
          for (let sec = waitSec; sec > 0; sec--) {
            if (signal?.aborted) break;
            if (nextItem) patchItem(nextItem.id, { statusDetail: `Jeda antrean ${sec} dtk...` });
            await abortableDelay(Math.min(1000, interVideoDelayMs), signal);
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') break;
          throw err;
        }
      }
    }
  } finally {
    const leftoverSlot = prefetchRef.current;
    prefetchRef.current = null;
    if (leftoverSlot) {
      void leftoverSlot.outcome.then((outcome) => {
        if (outcome.ok) cleanupUnusedPrefetchedUpload(outcome.upload);
      });
    }
  }
}
