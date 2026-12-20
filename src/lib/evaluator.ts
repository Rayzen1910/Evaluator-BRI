/**
 * Orkestrator evaluasi roleplay BRI di sisi klien: helper storage/konfigurasi API key,
 * parser panduan (Excel/PDF/DOCX/gambar), unggah video Gemini (server/direct BYOK), dan alur penilaian.
 * Pipeline 6 tahap: Stage 1 checklist skrip -> Stage 2 unggah video & audio -> Stage 3-4 observasi
 * visual/gerakan -> Stage 5 transkripsi audio-only (Gemini Transcribe/Deepgram/Groq) -> Stage 6 cross-check
 * paralel Cabang A teks + Cabang B visual lalu merge & post-validasi; Stage 7 re-verify opsional.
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
  PASS2_TEXT_BRANCH_SCHEMA,
  PASS2_VISUAL_BRANCH_SCHEMA,
  buildPass2TextBranchPrompt,
  buildPass2VisualBranchPrompt,
  buildVisualMovementPrompt,
  buildAudioTranscriptPrompt,
  buildTranscriptPolishPrompt,
  buildBoundedGuidesText,
  buildGuideImageParts,
  buildTargetedReverifyPrompt,
  classifyGuideAuditMode,
  extractScriptKeywords,
  formatDuration,
  resolveInitialModel,
  GUIDE_IMAGE_MIME_TYPES,
  maskApiKeyValues,
  mergePass2BranchResults,
  parseGeminiApiKeys,
  postValidateEvaluationResult,
  tryParseEvalJson,
  tryParsePass2TextBranchJson,
  tryParsePass2VisualBranchJson,
  type AuditMode,
  type GeminiEvalJson,
  type Pass2BranchError,
  type Pass2TextBranchJson,
  type Pass2VisualBranchJson,
  type GuideImageMimeType,
  type ReverifyRange,
} from './evaluatorCore';
import {
  decodeVideoAudioBuffer,
  detectIsNoisyAudio,
  detectSpeechSegments,
  extractAudioBlobFromVideo,
  extractConcatenatedSpeechWav,
  preprocessVideoVocalFilter,
  remapConcatTimestamp,
  type ConcatSpeechMapEntry,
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
import {
  callCustomChatCompletion,
  CustomEndpointError,
  getActiveCustomEndpoints,
  loadCustomEndpointConfig,
  maskSecret,
} from './customEndpoint';
import {
  buildCustomVocabulary,
  getLearningContextForPrompt,
  getPersistentGlossary,
  getTopCorrectionsForRole,
} from './learningStore';

export * from './evaluatorCore';

const HELIUM_MODEL_ID = 'gemini-helium';
const HELIUM_DISPLAY_LABEL = 'Gemini Helium';
const DECISION_PRECHECK_MODEL_ID = 'gemini-decision-2';
const DECISION_PRECHECK_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const DECISION_PRECHECK_TIMEOUT_MS = 10_000;
const LEGACY_GEMINI_FALLBACK_IDS = [
  'gemini-4-hydrogen',
  'gemini-4-hydrogen-fast',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
] as const;

/** Rantai fallback direct: gemini-helium utama dan langsung diikuti gemini-4-hydrogen. */
function getDirectFallbackChain(initialModel: string): string[] {
  const legacy = getModelFallbackChain(initialModel);
  if (initialModel === HELIUM_MODEL_ID) {
    const rest = legacy.filter((id) => id !== HELIUM_MODEL_ID);
    return [HELIUM_MODEL_ID, ...(rest.length > 0 ? rest : LEGACY_GEMINI_FALLBACK_IDS)];
  }
  return legacy;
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

/** Deepgram API Key opsional (Settings); kosong = Stage 5 & "Cek Audio" fallback ke Gemini. */
export const DEEPGRAM_KEY_STORAGE_KEY = 'custom_deepgram_key';

/**
 * Ambil semua Deepgram API key opsional yang tersimpan di localStorage.
 * @returns Array key; kosong bila belum diatur.
 */
export function getCustomDeepgramKeys(): string[] {
  return parseGeminiApiKeys(safeGetItem(DEEPGRAM_KEY_STORAGE_KEY));
}

/**
 * Ambil Deepgram API key pertama yang tersimpan di localStorage.
 * @returns Key pertama atau '' bila kosong.
 */
export function getCustomDeepgramKey(): string {
  return getCustomDeepgramKeys()[0] || '';
}

/**
 * Simpan daftar Deepgram API key opsional (satu per baris) atau hapus bila kosong.
 */
export function saveCustomDeepgramKey(key: string): void {
  const normalized = parseGeminiApiKeys(key).join('\n');
  if (normalized) safeSetItem(DEEPGRAM_KEY_STORAGE_KEY, normalized);
  else safeRemoveItem(DEEPGRAM_KEY_STORAGE_KEY);
}

/** Groq API Key opsional (Settings); kosong = fallback ke env server lalu Deepgram/Gemini. */
export const GROQ_KEY_STORAGE_KEY = 'custom_groq_key';

/**
 * Ambil semua Groq API key opsional yang tersimpan di localStorage.
 * @returns Array key; kosong bila belum diatur.
 */
export function getCustomGroqKeys(): string[] {
  return parseGeminiApiKeys(safeGetItem(GROQ_KEY_STORAGE_KEY));
}

/**
 * Ambil Groq API key pertama yang tersimpan di localStorage.
 * @returns Key pertama atau '' bila kosong.
 */
export function getCustomGroqKey(): string {
  return getCustomGroqKeys()[0] || '';
}

/**
 * Simpan daftar Groq API key opsional (satu per baris) atau hapus bila kosong.
 */
export function saveCustomGroqKey(key: string): void {
  const normalized = parseGeminiApiKeys(key).join('\n');
  if (normalized) safeSetItem(GROQ_KEY_STORAGE_KEY, normalized);
  else safeRemoveItem(GROQ_KEY_STORAGE_KEY);
}

/**
 * Samarkan semua API key Gemini/Deepgram/Groq (plus extraSecrets) dalam teks bebas.
 * @returns Teks yang aman ditampilkan atau dicatat ke log.
 */
export function maskApiKeysInText(text: string, extraSecrets: Iterable<string> = []): string {
  return maskApiKeyValues(text, [
    ...getCustomStoredApiKeys(),
    ...getCustomDeepgramKeys(),
    ...getCustomGroqKeys(),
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
 * maksimal 2x pada model yang sama saat terjadi error HTTP 503 atau 500 cepat (<20 dtk);
 * pada 503/500 lambat (>=20 dtk) langsung fallback ke model berikutnya.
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

      if (
        (status === 503 || status === 500) &&
        elapsedMs < 20_000 &&
        attempt < BACKOFF_DELAYS_SEC.length
      ) {
        const waitSec = BACKOFF_DELAYS_SEC[attempt];
        const reason = status === 500 ? 'Gangguan server (500)' : 'Server sibuk (503)';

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
  if (modelPresetId === 'gemini-4-hydrogen') return 'HIGH';
  return spec.thinkingLevel;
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

interface DeepgramUtterance {
  startSec?: number;
  speaker?: number;
  text?: string;
}

/**
 * Format detik menjadi timestamp `MM:SS` (menit bisa >59) untuk baris transkrip.
 */
function formatDeepgramTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Transkripsi Deepgram Nova-3 via /api/deepgram/transcribe untuk rentang [startSec, endSec]:
 * WAV 16 kHz mono diiris 120 dtk (overlap 3 dtk, ~3,84 MB per chunk untuk batas Vercel),
 * maksimal 3 chunk berjalan bersamaan, keyterm BRI dari skrip (endpoint membatasi 100),
 * format `[MM:SS] Speaker N: teks`.
 * Kunci kosong -> ''. Endpoint gagal -> throw (pemanggil fallback ke Gemini).
 */
async function transcribeWithDeepgram(params: {
  sourceFile: File;
  startSec: number;
  endSec: number;
  guidesText: string;
  signal?: AbortSignal;
  onChunk?: (chunkIndex: number, chunkCount: number, startSec: number, endSec: number) => void;
}): Promise<string> {
  const apiKeys = getCustomDeepgramKeys();
  if (apiKeys.length === 0) return '';
  let keyIdx = 0;
  const { sourceFile, startSec, endSec, signal } = params;
  if (!(endSec > startSec)) return '';
  const ranges: { startSec: number; endSec: number }[] = [];
  for (let s = startSec; s < endSec; s += 117) {
    ranges.push({ startSec: s, endSec: Math.min(s + 120, endSec) });
  }
  const genericKeyterms = new Set(['FILE', 'PANDUAN', 'ROLEPLAY', 'SCRIPT', 'CHECKLIST']);
  const keytermParams = new URLSearchParams();
  // Istilah inti BRI selalu di-seed pertama; kata kunci skrip mengisi sisa kuota endpoint (maks 100).
  const coreKeyterms = ['Bank BRI', 'bertransaksi', 'BRImo', 'QLola', 'QRIS', 'IKO', 'BritAma', 'Reksadana', 'Tabungan Emas'];
  const seenKeyterms = new Set<string>();
  const persistentGlossary = await getPersistentGlossary().catch(() => [] as string[]);
  for (const term of [
    ...coreKeyterms,
    ...persistentGlossary,
    ...extractScriptKeywords(params.guidesText || '', 100),
  ]) {
    const t = term.trim();
    const key = t.toLowerCase();
    if (!t || genericKeyterms.has(t.toUpperCase()) || seenKeyterms.has(key)) continue;
    seenKeyterms.add(key);
    keytermParams.append('keyterm', t);
    if (seenKeyterms.size >= 100) break;
  }
  const qs = keytermParams.toString();
  const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
  // Maksimal 3 chunk bersamaan; hasil disimpan per indeks rentang agar urutan kronologis tetap
  // terjaga saat baris dirakit dan dideduplikasi di bawah, walau chunk selesai tidak berurutan.
  const chunkResults: Array<{ utterances: DeepgramUtterance[]; fullText: string } | undefined> =
    new Array(ranges.length);
  let nextChunkIndex = 0;
  let firstChunkError: unknown;
  const runChunk = async (): Promise<void> => {
    while (firstChunkError === undefined) {
      const i = nextChunkIndex++;
      if (i >= ranges.length) return;
      const range = ranges[i];
      try {
        params.onChunk?.(i + 1, ranges.length, range.startSec, range.endSec);
        const slice = await extractAudioBlobFromVideo(decodedAudio, {
          start: range.startSec,
          end: range.endSec,
        });
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        let res: Response;
        for (;;) {
          const usedKeyIdx = keyIdx;
          res = await fetch(`/api/deepgram/transcribe${qs ? `?${qs}` : ''}`, {
            method: 'POST',
            headers: { 'x-deepgram-key': apiKeys[usedKeyIdx], 'Content-Type': 'audio/wav' },
            body: slice,
            signal,
          });
          if (res.ok) break;
          if (
            (res.status === 401 || res.status === 403 || res.status === 429) &&
            usedKeyIdx < apiKeys.length - 1
          ) {
            if (keyIdx === usedKeyIdx) keyIdx++;
            continue;
          }
          throw new Error(`Deepgram HTTP ${res.status}`);
        }
        const data = (await res.json().catch(() => null)) as {
          utterances?: DeepgramUtterance[];
          fullText?: string;
        } | null;
        chunkResults[i] = {
          utterances: data?.utterances ?? [],
          fullText: (data?.fullText || '').trim(),
        };
      } catch (err) {
        if (firstChunkError === undefined) firstChunkError = err;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, ranges.length) }, () => runChunk()));
  if (firstChunkError !== undefined) throw firstChunkError;

  const seen = new Set<string>();
  const lines: string[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    const result = chunkResults[i];
    if (!result) continue;
    if (result.utterances.length === 0) {
      if (result.fullText && !seen.has(result.fullText)) {
        seen.add(result.fullText);
        lines.push(result.fullText);
      }
      continue;
    }
    for (const u of result.utterances) {
      const text = (u.text || '').trim();
      if (!text) continue;
      const line = `[${formatDeepgramTimestamp(range.startSec + (Number(u.startSec) || 0))}] Speaker ${Math.trunc(Number(u.speaker) || 0)}: ${text}`;
      const key = line.replace(/\s+/g, ' ');
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }
  }
  return lines.join('\n').trim();
}

// Batas payload request Vercel Function adalah ~4.5 MB; jaga <= 3.5 MB agar tidak kena 413.
const MAX_GROQ_WAV_BYTES = Math.floor(3.5 * 1024 * 1024);

/**
 * Transkripsi Groq Whisper (`whisper-large-v3`) via /api/groq/transcribe untuk rentang [startSec, endSec]:
 * WAV diiris dalam chunk < 20 MB agar aman di bawah batas 25 MB Groq,
 * memakai kunci `custom_groq_key` atau fallback env server. Endpoint gagal -> throw agar fallback ke Deepgram/Gemini.
 * VAD lokal (Silero) melewati chunk diam total; VAD gagal (`null`) -> chunk penuh seperti semula.
 */
async function transcribeWithGroqWhisper(params: {
  sourceFile: File;
  startSec: number;
  endSec: number;
  guidesText?: string;
  signal?: AbortSignal;
  onChunk?: (chunkIndex: number, chunkCount: number, startSec: number, endSec: number) => void;
}): Promise<string> {
  const { sourceFile, startSec, endSec, signal } = params;
  if (!(endSec > startSec)) return '';
  const apiKeys = getCustomGroqKeys();
  let keyIdx = 0;
  // Kata kunci skrip (maks 20) + glosarium persisten dikirim sebagai prompt domain agar istilah BRI tidak salah dengar.
  const persistentGlossary = await getPersistentGlossary().catch(() => [] as string[]);
  const scriptKeywords = [...persistentGlossary, ...extractScriptKeywords(params.guidesText || '', 20)]
    .join(', ')
    .replace(/\s+/g, ' ')
    .slice(0, 200)
    .trim();
  const queue: { startSec: number; endSec: number }[] = [];
  for (let s = startSec; s < endSec; s += 357) {
    queue.push({ startSec: s, endSec: Math.min(s + 360, endSec) });
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
  let processed = 0;

  // Satu irisan -> /api/groq/transcribe; timestamp utterance digeser dari offsetSec irisan itu.
  const transcribeSlice = async (
    slice: Blob,
    offsetSec: number,
    map?: ConcatSpeechMapEntry[]
  ): Promise<void> => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    let res: Response;
    for (;;) {
      const headers: Record<string, string> = { 'Content-Type': 'audio/wav' };
      const apiKey = apiKeys[keyIdx];
      if (apiKey) headers['x-groq-key'] = apiKey;
      if (scriptKeywords) headers['x-groq-prompt'] = scriptKeywords;
      res = await fetch('/api/groq/transcribe', {
        method: 'POST',
        headers,
        body: slice,
        signal,
      });
      if (res.ok) break;
      if ((res.status === 401 || res.status === 403 || res.status === 429) && keyIdx < apiKeys.length - 1) {
        keyIdx++;
        continue;
      }
      throw new Error(`Groq Whisper HTTP ${res.status}`);
    }
    const data = (await res.json().catch(() => null)) as {
      utterances?: DeepgramUtterance[];
      transcript?: string;
      fullText?: string;
    } | null;
    const utterances = data?.utterances ?? [];
    if (utterances.length === 0) {
      const fallbackText = (data?.transcript || data?.fullText || '').trim();
      if (fallbackText && !seen.has(fallbackText)) {
        seen.add(fallbackText);
        lines.push(fallbackText);
      }
      return;
    }
    for (const u of utterances) {
      const text = (u.text || '').trim();
      if (!text) continue;
      const line = `[${formatDeepgramTimestamp(map ? remapConcatTimestamp(Number(u.startSec) || 0, map) : offsetSec + (Number(u.startSec) || 0))}] Speaker ${Math.trunc(Number(u.speaker) || 0)}: ${text}`;
      const key = line.replace(/\s+/g, ' ');
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }
  };

  while (queue.length > 0) {
    const range = queue.shift()!;
    const speechSegments = await detectSpeechSegments(decodedAudio, {
      start: range.startSec,
      end: range.endSec,
    });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (speechSegments !== null && speechSegments.length === 0) {
      processed += 1;
      params.onChunk?.(processed, processed + queue.length, range.startSec, range.endSec);
      continue;
    }
    if (speechSegments !== null) {
      processed += 1;
      params.onChunk?.(processed, processed + queue.length, range.startSec, range.endSec);
      // Semua segmen bicara satu chunk dirakit menjadi 1 WAV gabungan (1 request Groq),
      // bukan request per segmen; hanya dibagi dua bila WAV gabungan melewati batas Groq.
      const sendSpeechSegments = async (
        segments: Array<{ startSec: number; endSec: number }>
      ): Promise<void> => {
        if (segments.length === 0) return;
        const { blob, map } = await extractConcatenatedSpeechWav(decodedAudio, segments);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (blob.size > MAX_GROQ_WAV_BYTES && segments.length > 1) {
          const mid = Math.floor(segments.length / 2);
          await sendSpeechSegments(segments.slice(0, mid));
          await sendSpeechSegments(segments.slice(mid));
          return;
        }
        await transcribeSlice(blob, 0, map);
      };
      await sendSpeechSegments(speechSegments);
      continue;
    }
    const slice = await extractAudioBlobFromVideo(decodedAudio, { start: range.startSec, end: range.endSec });
    if (slice.size > MAX_GROQ_WAV_BYTES && range.endSec - range.startSec > 10) {
      const mid = Math.floor((range.startSec + range.endSec) / 2);
      queue.unshift(
        { startSec: range.startSec, endSec: mid },
        { startSec: Math.max(range.startSec, mid - 3), endSec: range.endSec }
      );
      continue;
    }
    processed += 1;
    params.onChunk?.(processed, processed + queue.length, range.startSec, range.endSec);
    await transcribeSlice(slice, range.startSec);
  }
  return lines.join('\n').trim();
}

const GEMINI_TRANSCRIBE_MAX_DIARIZATION_SEC = 15 * 60;
const GEMINI_TRANSCRIBE_TIMEOUT_MS = 45_000;

interface GeminiTranscribeWordInfo {
  text: string;
  speaker: string;
  startSec: number | null;
  endSec: number | null;
}

/** Parse offset kata Gemini Transcribe (`"12.340s"`, angka, atau `"MM:SS.sss"`) menjadi detik. */
function parseGeminiTranscribeOffsetSec(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  if (raw.includes(':')) {
    const parts = raw.split(':').map((part) => Number.parseFloat(part.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }
  const parsed = Number.parseFloat(raw.replace(/s$/i, '').trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** Normalisasi label pembicara Gemini (`spk:0`, `Speaker 1`, `0`) ke format `Speaker N`. */
function normalizeGeminiSpeakerLabel(raw: unknown): string {
  const label = String(raw ?? '').trim();
  if (!label) return 'Speaker 0';
  const numbered = label.match(/^(?:spk:?|speaker\s*)(\d+)$/i);
  if (numbered) return `Speaker ${Number(numbered[1])}`;
  return label.replace(/^spk:?\s*/i, '').trim() || 'Speaker 0';
}

/**
 * Kumpulkan kata beserta speaker dan offset dari anotasi `word_info` respons Interactions API.
 * @returns Array kata ternormalisasi; kosong bila tidak ada anotasi kata.
 */
function collectGeminiTranscribeWords(
  data: Record<string, unknown>
): GeminiTranscribeWordInfo[] {
  const words: GeminiTranscribeWordInfo[] = [];
  const steps = Array.isArray(data.steps) ? data.steps : [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const contents = Array.isArray((step as Record<string, unknown>).content)
      ? ((step as Record<string, unknown>).content as unknown[])
      : [];
    for (const content of contents) {
      if (!content || typeof content !== 'object') continue;
      const annotations = Array.isArray((content as Record<string, unknown>).annotations)
        ? ((content as Record<string, unknown>).annotations as unknown[])
        : [];
      for (const annotation of annotations) {
        if (!annotation || typeof annotation !== 'object') continue;
        const ann = annotation as Record<string, unknown>;
        if (ann.type !== 'word_info') continue;
        const text = typeof ann.text === 'string' ? ann.text : '';
        if (!text.trim()) continue;
        words.push({
          text,
          speaker: normalizeGeminiSpeakerLabel(ann.speaker),
          startSec: parseGeminiTranscribeOffsetSec(ann.start_offset ?? ann.startOffset),
          endSec: parseGeminiTranscribeOffsetSec(ann.end_offset ?? ann.endOffset),
        });
      }
    }
  }
  return words;
}

/**
 * Ambil teks transkrip mentah dari field output_text/outputText atau konten step Interactions API.
 */
function extractGeminiTranscribeOutputText(data: Record<string, unknown>): string {
  const direct =
    typeof data.output_text === 'string'
      ? data.output_text
      : typeof data.outputText === 'string'
        ? data.outputText
        : '';
  if (direct.trim()) return direct;
  const parts: string[] = [];
  const steps = Array.isArray(data.steps) ? data.steps : [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const contents = Array.isArray((step as Record<string, unknown>).content)
      ? ((step as Record<string, unknown>).content as unknown[])
      : [];
    for (const content of contents) {
      if (!content || typeof content !== 'object') continue;
      const text = (content as Record<string, unknown>).text;
      if (typeof text === 'string' && text.trim()) parts.push(text);
    }
  }
  return parts.join('\n');
}

/**
 * Normalisasi respons Interactions API menjadi format transkrip `[MM:SS] Speaker N: teks`:
 * kata-kata `word_info` dikelompokkan per pembicara berurutan (baris baru juga saat jeda >= 1,5 dtk),
 * digeser dari offset rentang asal. Tanpa anotasi kata -> teks output apa adanya.
 */
function normalizeGeminiTranscribeResponse(
  data: Record<string, unknown>,
  offsetSec: number
): string {
  const words = collectGeminiTranscribeWords(data);
  if (words.length > 0) {
    if (!words.some((w) => w.startSec !== null)) {
      // Anotasi rentang penuh per segmen (tanpa offset): satu baris per segmen.
      return words
        .map((w) => {
          const text = w.text.trim();
          return text ? `[${formatDeepgramTimestamp(offsetSec)}] ${w.speaker}: ${text}` : '';
        })
        .filter(Boolean)
        .join('\n')
        .trim();
    }
    const sorted = [...words].sort(
      (a, b) =>
        (a.startSec ?? Number.MAX_SAFE_INTEGER) - (b.startSec ?? Number.MAX_SAFE_INTEGER)
    );
    const lines: string[] = [];
    let currentSpeaker = '';
    let currentStartSec = offsetSec;
    let currentWords: string[] = [];
    let prevEndSec: number | null = null;
    const flush = () => {
      if (currentWords.length === 0) return;
      lines.push(
        `[${formatDeepgramTimestamp(currentStartSec)}] ${currentSpeaker}: ${currentWords.join(' ')}`
      );
      currentWords = [];
    };
    for (const word of sorted) {
      const text = word.text.trim();
      if (!text) continue;
      const speaker = word.speaker || 'Speaker 0';
      const gapBreak =
        prevEndSec !== null && word.startSec !== null && word.startSec - prevEndSec >= 1.5;
      if (currentWords.length === 0) {
        currentSpeaker = speaker;
        currentStartSec = offsetSec + (word.startSec ?? 0);
        currentWords = [text];
      } else if (speaker !== currentSpeaker || gapBreak) {
        flush();
        currentSpeaker = speaker;
        currentStartSec = offsetSec + (word.startSec ?? 0);
        currentWords = [text];
      } else {
        currentWords.push(text);
      }
      prevEndSec = word.endSec ?? word.startSec ?? prevEndSec;
    }
    flush();
    return lines.join('\n').trim();
  }

  const outputText = extractGeminiTranscribeOutputText(data);
  if (!outputText.trim()) return '';
  const paragraphs = outputText
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (paragraphs.every((line) => line.startsWith('['))) return paragraphs.join('\n').trim();
  return paragraphs
    .map((line) => `[${formatDeepgramTimestamp(offsetSec)}] Speaker 0: ${line}`)
    .join('\n')
    .trim();
}

/**
 * Transkripsi utama Gemini Transcribe 1 via Interactions API (`v1beta/interactions`) untuk
 * rentang [startSec, endSec]: audio difilter/diekstrak sebagai WAV 16 kHz mono, diunggah lewat
 * Files API (direct), lalu ditranskripsikan verbatim dengan diarization + timestamp per kata
 * untuk klip <= 15 menit (diarization dihilangkan bila lebih panjang; mode `smart` tidak dipakai).
 * `custom_vocabulary` berasal dari `buildCustomVocabulary()` (glosarium persisten + istilah
 * salah dengar dari koreksi auditor). Timeout 45 dtk per percobaan membatasi transcribe retry agar
 * gagal cepat ke fallback Deepgram/Groq/Gemini alih-alih menggantung; retry 3x exponential backoff
 * (5/10/20 dtk) pada 503/429/500 via `executeWithModelBackoffRetry`. Key Gemini kosong -> ''.
 * Gagal -> throw (pemanggil fallback ke Deepgram/Groq); pesan error selalu di-mask, kunci mentah
 * tidak pernah dicatat.
 */
async function transcribeWithGeminiTranscribe(params: {
  sourceFile: File;
  startSec: number;
  endSec: number;
  guidesText?: string;
  apiKey: string;
  signal?: AbortSignal;
  onChunk?: (chunkIndex: number, chunkCount: number, startSec: number, endSec: number) => void;
  onStatus?: (status: string) => void;
}): Promise<string> {
  const { sourceFile, startSec, endSec, apiKey, signal } = params;
  if (rejectedApiFeatures.has('gemini-transcribe-1')) {
    throw new AnalyzeHttpError('gemini-transcribe-1 skipped (cached 400/404 in session)', 404);
  }
  if (!apiKey.trim()) return '';
  if (!(endSec > startSec)) return '';
  const clipDurationSec = endSec - startSec;
  const useDiarization = clipDurationSec <= GEMINI_TRANSCRIBE_MAX_DIARIZATION_SEC;
  params.onChunk?.(1, 1, startSec, endSec);

  const [glossary, correctionsByRole] = await Promise.all([
    getPersistentGlossary().catch(() => [] as string[]),
    Promise.all(
      (['Satpam/GM', 'Teller', 'CS', 'UB'] as const).map((role) =>
        getTopCorrectionsForRole(role, 25).catch(() => [])
      )
    ),
  ]);
  const customVocabulary = buildCustomVocabulary(glossary, correctionsByRole.flat());

  const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
  const isFullRange = startSec <= 0 && endSec >= decodedAudio.duration - 0.05;
  const slice = isFullRange
    ? await getCachedFullWav16kBlob(sourceFile)
    : await extractAudioBlobFromVideo(decodedAudio, {
        start: startSec,
        end: endSec,
      });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const uploaded = await uploadDirectWithApiKey({
    file: toWavFile(slice, sourceFile.name, '_gemini-transcribe'),
    apiKey,
    onProgress: () => {},
    onStatus: (status) => params.onStatus?.(status),
    signal,
  });
  try {
    const ready = await waitDirectFileReady({
      initialFile: uploaded,
      apiKey,
      onProgress: () => {},
      onStatus: (status) => params.onStatus?.(status),
      signal,
    });
    const mode = useDiarization
      ? {
          type: 'verbatim',
          diarization_mode: 'speaker',
          timestamp_granularities: ['word'],
        }
      : { type: 'verbatim', timestamp_granularities: ['word'] };
    const body = JSON.stringify({
      model: 'gemini-transcribe-1',
      store: false,
      input: [
        {
          type: 'audio',
          uri: ready.uri,
          mime_type: ready.mimeType || 'audio/wav',
        },
      ],
      generation_config: {
        transcription_config: {
          language_codes: ['id-ID', 'jv-ID'],
          custom_vocabulary: customVocabulary,
          mode,
        },
      },
    });

    return await executeWithModelBackoffRetry({
      modelLabel: 'Gemini Transcribe 1',
      onStatus: params.onStatus ?? (() => {}),
      signal,
      attemptFn: async () => {
        const controller = new AbortController();
        let timedOut = false;
        const timeoutTimer = window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, GEMINI_TRANSCRIBE_TIMEOUT_MS);
        const onExternalAbort = () => controller.abort(signal?.reason);
        if (signal?.aborted) {
          controller.abort(signal.reason);
        } else {
          signal?.addEventListener('abort', onExternalAbort, { once: true });
        }
        try {
          const res = await fetch(
            'https://generativelanguage.googleapis.com/v1beta/interactions',
            {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body,
            }
          );
          if (!res.ok) {
            if (res.status === 400 || res.status === 404) {
              rejectedApiFeatures.add('gemini-transcribe-1');
            }
            recordGeminiKeyError(apiKey, res.status);
            const errBody = await res.text().catch(() => '');
            throw new AnalyzeHttpError(
              maskApiKeysInText(errBody.slice(0, 180), [apiKey]) ||
                `Gemini Transcribe HTTP ${res.status}`,
              res.status
            );
          }
          const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (!data || typeof data !== 'object') {
            throw new AnalyzeHttpError(
              'empty_response: Respons Gemini Transcribe tidak valid.',
              502,
              'empty_response'
            );
          }
          const interactionStatus = String(data.status || '').trim().toLowerCase();
          if (
            interactionStatus &&
            interactionStatus !== 'completed' &&
            interactionStatus !== 'complete' &&
            interactionStatus !== 'succeeded'
          ) {
            const rawErr = data.error;
            const errText =
              typeof rawErr === 'string'
                ? rawErr
                : rawErr && typeof rawErr === 'object' && typeof (rawErr as { message?: unknown }).message === 'string'
                  ? ((rawErr as { message: string }).message as string)
                  : '';
            throw new AnalyzeHttpError(
              maskApiKeysInText(errText.slice(0, 180), [apiKey]) ||
                `Gemini Transcribe berstatus ${interactionStatus}.`,
              502
            );
          }
          const normalized = normalizeGeminiTranscribeResponse(data, startSec);
          if (!normalized) {
            throw new AnalyzeHttpError(
              'empty_response: Gemini Transcribe tidak menghasilkan teks.',
              502,
              'empty_response'
            );
          }
          recordGeminiKeySuccess(apiKey);
          return normalized;
        } catch (err) {
          if (timedOut && !signal?.aborted) {
            throw new AnalyzeHttpError(
              `timeout: Respons Gemini Transcribe tidak selesai dalam ${Math.round(GEMINI_TRANSCRIBE_TIMEOUT_MS / 1000)} dtk.`,
              408
            );
          }
          throw err;
        } finally {
          window.clearTimeout(timeoutTimer);
          signal?.removeEventListener('abort', onExternalAbort);
        }
      },
    });
  } finally {
    deleteDirectFile(apiKey, uploaded.name);
  }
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

interface Decision2Answer {
  type?: string;
  noul?: number;
  choice?: string;
  confidence?: number;
}

interface Decision2Response {
  answers?: Record<string, Decision2Answer | undefined>;
}

/**
 * Pre-check cepat opsional dengan Decisions API (gemini-decision-2, 0 output token):
 * klasifikasi biner/pilihan untuk peran, honorifik, KTP/IKD, info antrean, opening, closing.
 * Tidak pernah melempar error ke alur evaluasi: error/400/404/429/timeout -> ''.
 */
async function runDecision2Precheck(params: {
  apiKey: string;
  guidesText: string;
  transcriptText: string;
  signal?: AbortSignal;
}): Promise<string> {
  const apiKey = String(params.apiKey || '').trim();
  const transcript = String(params.transcriptText || '').trim();
  if (!apiKey || !transcript) return '';
  if (rejectedApiFeatures.has(DECISION_PRECHECK_MODEL_ID)) return '';

  const guideExcerpt = String(params.guidesText || '').trim().slice(0, 6000);
  const transcriptExcerpt = transcript.slice(0, 12_000);
  const input = [
    { type: 'text', text: `PANDUAN/SKRIP RINGKAS:\n${guideExcerpt || '(tidak ada teks panduan)'}\n` },
    { type: 'text', text: `TRANSKRIP STAGE 5 (AUDIO):\n${transcriptExcerpt}` },
  ];
  const questions = {
    role: {
      type: 'choice',
      instructions:
        'Tentukan peran petugas BRI yang paling sesuai berdasarkan transkrip dan panduan: Satpam/GM, Teller, Customer Service, atau Universal Banker. Pilih unknown bila tidak dapat dipastikan.',
      criteria: {
        satpam_gm: 'Petugas berperan sebagai Satpam atau General Manager (menyambut, mengarahkan, menjaga area).',
        teller: 'Petugas berperan sebagai Teller (transaksi setor/tarik/transfer di counter).',
        customer_service: 'Petugas berperan sebagai Customer Service (layanan nasabah, pembukaan rekening, edukasi produk).',
        universal_banker: 'Petugas berperan sebagai Universal Banker (melayani transaksi dan konsultasi).',
        unknown: 'Tidak dapat dipastikan dari transkrip/panduan.',
      },
    },
    honorific: {
      type: 'choice',
      instructions:
        'Honorifik/sapaan yang paling tepat untuk sosok nasabah yang terdengar pada transkrip: Bapak, Ibu, Mas, Mbak, atau none bila tidak ada honorifik yang jelas.',
      criteria: {
        bapak: 'Nasabah disapa Bapak atau sosoknya jelas pria dewasa/tua.',
        ibu: 'Nasabah disapa Ibu atau sosoknya jelas wanita dewasa/tua.',
        mas: 'Nasabah disapa Mas atau sosoknya jelas pria muda.',
        mbak: 'Nasabah disapa Mbak atau sosoknya jelas wanita muda.',
        none: 'Tidak ada honorifik yang jelas pada transkrip.',
      },
    },
    ktp: {
      type: 'noul',
      instructions: 'Apakah petugas meminta atau menyebut KTP/IKD secara eksplisit?',
      criteria: {
        true_description: 'Ada permintaan/penyebutan KTP, KTP asli, atau IKD oleh petugas.',
        false_description: 'Tidak ada permintaan/penyebutan KTP/IKD sama sekali.',
      },
    },
    queue: {
      type: 'noul',
      instructions: 'Apakah petugas menyampaikan informasi antrean, tiket, QMS, atau Non-QMS?',
      criteria: {
        true_description: 'Ada informasi sisa antrean, nomor/tiket antrean, QMS, atau Non-QMS.',
        false_description: 'Tidak ada informasi antrean/tiket/QMS sama sekali.',
      },
    },
    greeting: {
      type: 'noul',
      instructions: 'Apakah ada sapaan/greeting pembuka yang jelas dari petugas?',
      criteria: {
        true_description: 'Petugas menyapa nasabah di awal (salam, sapaan, atau pembuka layanan).',
        false_description: 'Tidak ada sapaan pembuka yang jelas.',
      },
    },
    closing: {
      type: 'noul',
      instructions: 'Apakah ada frasa penutup/perpisahan yang jelas di akhir layanan?',
      criteria: {
        true_description: 'Ada terima kasih, ada lagi yang bisa dibantu, hati-hati di jalan, atau salam penutup.',
        false_description: 'Tidak ada frasa penutup/perpisahan yang jelas.',
      },
    },
  };

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), DECISION_PRECHECK_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort(params.signal?.reason);
  if (params.signal?.aborted) {
    controller.abort(params.signal.reason);
  } else {
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(DECISION_PRECHECK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: DECISION_PRECHECK_MODEL_ID,
        input,
        questions,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      if (res.status === 400 || res.status === 404) {
        rejectedApiFeatures.add(DECISION_PRECHECK_MODEL_ID);
      }
      return '';
    }
    const data = (await res.json().catch(() => ({}))) as Decision2Response;
    const answers = data.answers || {};
    const hints: Record<string, unknown> = {};

    const role = answers.role;
    if (role?.type === 'choice' && role.choice && role.choice !== 'unknown' && (role.confidence ?? 0) >= 0.6) {
      hints.role = role.choice;
    }
    const honorific = answers.honorific;
    if (honorific?.type === 'choice' && honorific.choice && (honorific.confidence ?? 0) >= 0.6) {
      hints.honorific = honorific.choice;
    }
    const addNoulHint = (answerKey: string, hintKey: string) => {
      const answer = answers[answerKey];
      if (answer?.type !== 'noul' || typeof answer.noul !== 'number') return;
      if ((answer.confidence ?? 0) < 0.8) return;
      if (answer.noul >= 0.8) hints[hintKey] = true;
      else if (answer.noul <= 0.2) hints[hintKey] = false;
    };
    addNoulHint('ktp', 'ktp');
    addNoulHint('queue', 'queue');
    addNoulHint('greeting', 'greeting');
    addNoulHint('closing', 'closing');

    return Object.keys(hints).length > 0 ? JSON.stringify(hints) : '';
  } catch {
    return '';
  } finally {
    window.clearTimeout(timer);
    params.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Pipeline direct 7 tahap per model: 3-4 Visual/Movement (fileUri, HIGH) -> 5 Audio-only
 * (audioFileUri) -> 6 Cross-check paralel Cabang A teks-only dari transkrip + Cabang B video
 * resolusi rendah via Promise.all lalu mergePass2BranchResults -> 7 maks 1x targeted re-verify.
 * Stage 1-2 ditangani evaluateVideoDirect. Retry 429/503/500 di lapisan pemanggil & per cabang Stage 6.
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
  durationSeconds?: number | null;
  compactRetry: boolean;
  thinkingLevel?: ThinkingLevelOverride;
  stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string };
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
  const processing = getDirectProcessingConfig(modelPresetId, durationSeconds);
  const coreThinkingLevel = resolveDirectThinkingLevel(modelPresetId, 'rubric');
  const metadataThinkingLevel = resolveDirectThinkingLevel(modelPresetId, 'metadata');
  // Override manual Mode Berpikir hanya untuk penilaian rubrik (Stage 6); audio/observasi tetap.
  const gradingThinkingLevel = params.thinkingLevel ?? coreThinkingLevel;

  // Telemetri MediaPipe lokal berjalan paralel dengan Stage 3-4/5 (maks 20 dtk; gagal -> '').
  // Checkpoint: bila sudah tersimpan dari percobaan sebelumnya, jangan jalankan MediaPipe lagi.
  const visionTelemetryPromise =
    params.stageCheckpoint?.visionTelemetry !== undefined
      ? Promise.resolve(params.stageCheckpoint.visionTelemetry)
      : sourceFile && durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? extractVideoVisionTelemetry(sourceFile, durationSeconds, signal).catch(() => '')
        : Promise.resolve('');

  // Stage 3-4: satu panggilan visual/movement (HIGH); gunakan checkpoint bila sudah ada (fallback/rotasi Stage 5).
  // Stage 3-5 dibungkus sebagai fungsi agar bisa berjalan paralel via Promise.all bila keduanya
  // belum tersimpan di checkpoint dan mode bukan visual_inspection (lihat dispatch di bawah).
  let visualText = (params.stageCheckpoint?.visualText || '').trim();
  let audioText = (params.stageCheckpoint?.audioText || '').trim();
  const runVisualObservation = async (): Promise<string> => {
    const startedAt = Date.now();
    try {
    stage(3, 'Observasi visual & gerakan', 'Mengamati gestur, postur & objek frame demi frame...');
    onProgress?.(58);
    const observedText = (
      await callDirectGemini({
        apiKey,
        modelPresetId,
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
        mediaResolution: stage34MediaResolution,
        thinkingLevel: metadataThinkingLevel,
        processing,
        temperature: 0.1,
        timeoutMs: 60_000,
        signal,
        onWaitProgress: (sec) =>
          stage(
            3,
            'Observasi visual & gerakan',
            `Mengamati gestur, postur & objek frame demi frame... menunggu respons Gemini ${sec} dtk (timeout 60 dtk)...`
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
    // Prioritas transkripsi audio-only: Gemini Transcribe 1 sebagai transkripsi utama;
    // bila gagal, Dual-STT paralel (Deepgram + Groq) bila kedua kunci terisi, satu STT bila
    // hanya satu kunci terisi, lalu jalur transkripsi Gemini di bawah bila semua gagal.
    if (sourceFile && durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0) {
      let sttProviderLabel = '';
      const hasGroq = getCustomGroqKeys().length > 0;
      const hasDeepgram = getCustomDeepgramKeys().length > 0;
      const fullEndSec = Math.floor(durationSeconds);
      try {
        const primaryText = await transcribeWithGeminiTranscribe({
          sourceFile,
          startSec: 0,
          endSec: fullEndSec,
          guidesText,
          apiKey,
          signal,
          onChunk: (i, n, s, e) =>
            stage(
              5,
              'Transkripsi audio-only',
              `Gemini Transcribe 1 audio ${i}/${n}: mentranskripsikan ${s}-${e} dtk...`
            ),
          onStatus: (msg) => stage(5, 'Transkripsi audio-only', msg),
        });
        if (primaryText) {
          const tsMatches = [...primaryText.matchAll(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g)];
          let maxTsSec: number | null = null;
          for (const m of tsMatches) {
            const sec = timeToSec(m[1]);
            if (sec != null && (maxTsSec == null || sec > maxTsSec)) {
              maxTsSec = sec;
            }
          }
          const isTruncated =
            fullEndSec >= 60 &&
            maxTsSec != null &&
            ((maxTsSec < Math.min(30, fullEndSec * 0.25)) ||
              (maxTsSec < fullEndSec * 0.35 && primaryText.trim().length < 250));
          if (isTruncated) {
            stage(
              5,
              'Transkripsi audio-only',
              `Transkrip Gemini Transcribe terpotong di ${maxTsSec} dtk dari ${fullEndSec} dtk; beralih ke fallback transkripsi...`
            );
            audioText = '';
          } else {
            audioText = primaryText;
            sttProviderLabel = 'Gemini Transcribe 1';
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        stage(
          5,
          'Transkripsi audio-only',
          'Transkripsi Gemini Transcribe gagal; beralih ke Deepgram/Groq...'
        );
      }
      const runGroq = () =>
        transcribeWithGroqWhisper({
          sourceFile,
          startSec: 0,
          endSec: fullEndSec,
          guidesText,
          signal,
          onChunk: (i, n, s, e) =>
            stage(5, 'Transkripsi audio-only', `Groq Whisper audio ${i}/${n}: mentranskripsikan ${s}-${e} dtk...`),
        });
      const runDeepgram = () =>
        transcribeWithDeepgram({
          sourceFile,
          startSec: 0,
          endSec: fullEndSec,
          guidesText,
          signal,
          onChunk: (i, n, s, e) =>
            stage(5, 'Transkripsi audio-only', `Deepgram Nova-3 audio ${i}/${n}: mentranskripsikan ${s}-${e} dtk...`),
        });
      if (!audioText && hasGroq && hasDeepgram) {
        stage(
          5,
          'Transkripsi audio-only',
          'Dual-STT: Deepgram Nova-3 dan Groq Whisper berjalan bersamaan untuk saling memeriksa...'
        );
        const [groqResult, deepgramResult] = await Promise.allSettled([runGroq(), runDeepgram()]);
        if (
          groqResult.status === 'rejected' &&
          groqResult.reason instanceof DOMException &&
          groqResult.reason.name === 'AbortError'
        ) {
          throw groqResult.reason;
        }
        if (
          deepgramResult.status === 'rejected' &&
          deepgramResult.reason instanceof DOMException &&
          deepgramResult.reason.name === 'AbortError'
        ) {
          throw deepgramResult.reason;
        }
        const groqText = groqResult.status === 'fulfilled' ? groqResult.value.trim() : '';
        const dgText = deepgramResult.status === 'fulfilled' ? deepgramResult.value.trim() : '';
        if (groqText && dgText) {
          audioText = `[TRANSKRIP A — DEEPGRAM NOVA-3 (Pembicara & Timestamp)]\n${dgText}\n\n[TRANSKRIP B — GROQ WHISPER LARGE-V3 (Pembanding Kata)]\n${groqText}`;
          sttProviderLabel = 'Dual-STT (Deepgram + Groq)';
        } else if (dgText) {
          audioText = dgText;
          sttProviderLabel = 'Deepgram';
        } else if (groqText) {
          audioText = groqText;
          sttProviderLabel = 'Groq Whisper';
        } else {
          stage(5, 'Transkripsi audio-only', 'Dual-STT gagal; beralih ke transkripsi Gemini...');
          audioText = '';
        }
      } else if (!audioText && hasGroq) {
        try {
          audioText = await runGroq();
          if (audioText) sttProviderLabel = 'Groq Whisper';
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          stage(
            5,
            'Transkripsi audio-only',
            'Transkripsi Groq Whisper gagal; beralih ke transkripsi Gemini...'
          );
          audioText = '';
        }
      } else if (!audioText && hasDeepgram) {
        try {
          audioText = await runDeepgram();
          if (audioText) sttProviderLabel = 'Deepgram';
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          stage(
            5,
            'Transkripsi audio-only',
            'Transkripsi Deepgram gagal; beralih ke transkripsi Gemini...'
          );
          audioText = '';
        }
      }
      // STT = ground truth verbatim; Gemini hanya memoles ejaan/label peran (audio dilampirkan).
      // Transkrip utama Gemini Transcribe sudah verbatim terformat -> tidak dipoles ulang (LLM).
      // Gagal/kosong -> audioText dikosongkan agar jalur transkripsi Gemini di bawah berjalan.
      if (audioText && sttProviderLabel !== 'Gemini Transcribe 1') {
        const provider = sttProviderLabel || 'STT';
        try {
          stage(
            5,
            'Transkripsi audio-only',
            `Memoles transkrip ${provider} dengan Gemini (perbaikan ejaan & label Petugas/Nasabah)...`
          );
          const polished = (
            await callDirectGemini({
              apiKey,
              modelPresetId,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      fileData: {
                        fileUri: audioFileUri || fileUri,
                        mimeType: audioMimeType || (audioFileUri ? 'audio/wav' : mimeType),
                      },
                    },
                    { text: buildTranscriptPolishPrompt(audioText, { guidesText }) },
                  ],
                },
              ],
              // Polish hanya perbaikan ejaan/label (metadata ringan): LOW agar selesai cepat & hemat.
              thinkingLevel: metadataThinkingLevel,
              temperature: 0.1,
              signal,
              onWaitProgress: (sec) =>
                stage(
                  5,
                  'Transkripsi audio-only',
                  `Memoles transkrip ${provider} dengan Gemini... menunggu respons Gemini ${sec} dtk (timeout 120 dtk)...`
                ),
            })
          ).trim();
          audioText = polished || '';
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          stage(
            5,
            'Transkripsi audio-only',
            `Pemolesan transkrip ${provider} dengan Gemini gagal; beralih ke transkripsi Gemini...`
          );
          audioText = '';
        }
      }
    }
    if (!audioText) {
    const waitStage5 = (sec: number) =>
      stage(
        5,
        'Transkripsi audio-only',
        `Mendengarkan audio murni & mentranskripsikan verbatim... menunggu respons Gemini ${sec} dtk (timeout 120 dtk)...`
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
      try {
        const duration = Math.floor(durationSeconds as number);
        const ranges: { startSec: number; endSec: number }[] = [];
        for (let s = 0; s < duration; s += 145) {
          ranges.push({ startSec: s, endSec: Math.min(s + 150, duration) });
        }
        const seen = new Set<string>();
        const merged: string[] = [];
        const decodedAudio = await getCachedDecodedAudioBuffer(sourceFile);
        for (let i = 0; i < ranges.length; i++) {
          const { startSec, endSec } = ranges[i];
          stage(
            5,
            'Transkripsi audio-only',
            `Audio ${i + 1}/${ranges.length}: mentranskripsikan ${startSec}-${endSec} dtk...`
          );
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
            buildAudioTranscriptPrompt(guidesText, startSec),
            (sec) =>
              stage(
                5,
                'Transkripsi audio-only',
                `Audio ${i + 1}/${ranges.length}: mentranskripsikan ${startSec}-${endSec} dtk... menunggu respons Gemini ${sec} dtk (timeout 120 dtk)...`
              )
          );
          if (!chunkText) {
            throw new AnalyzeHttpError(
              'empty_response: Transkripsi audio per-chunk (Stage 5) tidak menghasilkan teks.',
              502,
              'empty_response'
            );
          }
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
        onStatus?.('Transkripsi audio per-chunk gagal; memakai audio dari video...');
        audioText = await transcribeAudio(fileUri, mimeType, singlePassPrompt());
      } finally {
        for (const name of tempAudioNames) deleteDirectFile(apiKey, name);
      }
    }
    }
    if (!audioText) {
      throw new AnalyzeHttpError(
        'empty_response: Transkripsi audio-only (Stage 5) tidak menghasilkan teks.',
        502,
        'empty_response'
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
  let degradedVisualOnlySkip = false;
  const hasActiveCustomFallback = getActiveCustomEndpoints(loadCustomEndpointConfig()).length > 0;
  const shouldRunVisualAndAudioInParallel =
    params.auditMode !== 'visual_inspection' && !visualText && !audioText;
  if (shouldRunVisualAndAudioInParallel) {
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
    } else if (visualRes.status === 'rejected') {
      const vErr = visualRes.reason;
      if (vErr instanceof DOMException && vErr.name === 'AbortError') throw vErr;
      if (audioText && hasActiveCustomFallback) {
        degradedVisualOnlySkip = true;
        visualText =
          '[Observasi visual dilewati sementara karena server visual Gemini sedang sibuk (503) — evaluasi dilanjutkan berbasis transkrip audio lengkap via Layanan AI Tambahan.]';
        stage(
          4,
          'Observasi visual & gerakan',
          'Server visual Gemini sibuk (503); melanjutkan penilaian dengan transkrip audio + Layanan AI Tambahan...'
        );
      } else {
        throw vErr;
      }
    }
    if (audioRes.status === 'rejected') {
      const aErr = audioRes.reason;
      if (aErr instanceof DOMException && aErr.name === 'AbortError') throw aErr;
      throw aErr;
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
      } catch (vErr) {
        if (vErr instanceof DOMException && vErr.name === 'AbortError') throw vErr;
        if (audioText && hasActiveCustomFallback) {
          degradedVisualOnlySkip = true;
          visualText =
            '[Observasi visual dilewati sementara karena server visual Gemini sedang sibuk (503) — evaluasi dilanjutkan berbasis transkrip audio lengkap via Layanan AI Tambahan.]';
          stage(
            4,
            'Observasi visual & gerakan',
            'Server visual Gemini sibuk (503); melanjutkan penilaian dengan transkrip audio + Layanan AI Tambahan...'
          );
        } else {
          throw vErr;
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

  // Stage 6: cross-check teks — visual + audio vs skrip (system instruction + schema JSON).
  const visionTelemetry = (await visionTelemetryPromise).trim();
  if (params.stageCheckpoint) {
    params.stageCheckpoint.visionTelemetry = visionTelemetry;
  }
  stage(6, 'Cross-check kesesuaian skrip', 'Mengaudit paralel: Cabang A teks/transkrip + Cabang B visual video...');
  const stage6StartedAt = Date.now();
  onProgress?.(86);
  const systemText = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;
  const learningContext = await getLearningContextForPrompt().catch(() => '');
  // Stage 6 diparalelkan menjadi dua cabang setelah transkripsi Stage 5 selesai:
  // Cabang A teks-only dari transkrip (skrip, nominal/pecahan, honorifik, timing KTP/antrean, SLA)
  // dan Cabang B video resolusi rendah (senyum, eye contact, namaste/berdiri, seragam, timer terlihat).
  // Panduan gambar dilampirkan sebagai inlineData pada kedua cabang agar foto checklist terbaca model.
  const guideImageParts = buildGuideImageParts(params.guideImages || []);
  const modelLabel = getDirectModelLabel(modelPresetId);
  type BranchOutcome<T> = { ok: true; value: T } | { ok: false; error: Pass2BranchError };
  const toBranchError = (branch: 'A' | 'B', err: unknown): Pass2BranchError => {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    const rawMessage = err instanceof Error ? err.message : String(err || 'tidak diketahui');
    return {
      branch,
      message: maskApiKeysInText(rawMessage, [apiKey]).slice(0, 300),
      status: getAnalyzeErrorStatus(err),
      code: err instanceof AnalyzeHttpError ? err.code : undefined,
    };
  };
  // Cabang A versi Gemini (default + fallback otomatis saat custom endpoint gagal).
  const runGeminiTextBranch = async (textBranchPrompt: string): Promise<Pass2TextBranchJson> => {
    const rawJson = await executeWithModelBackoffRetry({
      attemptFn: async () => {
        const raw = await callDirectGemini({
          apiKey,
          modelPresetId,
          contents: [
            {
              role: 'user',
              parts: [
                ...guideImageParts,
                {
                  text: textBranchPrompt,
                },
              ],
            },
          ],
          systemInstruction: systemText,
          responseMimeType: 'application/json',
          responseJsonSchema: PASS2_TEXT_BRANCH_SCHEMA,
          // Rubrik inti: HIGH pada gemini-4-hydrogen (bukan xhigh), LOW saat compact retry.
          thinkingLevel: compactRetry ? metadataThinkingLevel : gradingThinkingLevel,
          timeoutMs: 90_000,
          temperature: 0.1,
          signal,
          onWaitProgress: (sec) =>
            stage(
              6,
              'Cross-check kesesuaian skrip',
              `Cabang A (teks/transkrip): mengaudit skrip, nominal, honorifik & timing KTP/antrean... menunggu respons Gemini ${sec} dtk (timeout 90 dtk)...`
            ),
        });
        const parsed = tryParsePass2TextBranchJson(raw);
        if (!parsed) {
          throw new AnalyzeHttpError(
            'truncated_json: JSON Cabang A (teks) tidak dapat diuraikan.',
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
    return tryParsePass2TextBranchJson(rawJson) as Pass2TextBranchJson;
  };
  const runTextBranch = async (decisionHints = ''): Promise<Pass2TextBranchJson> => {
    const startedAt = Date.now();
    try {
      const textBranchPrompt = buildPass2TextBranchPrompt(audioText, guidesText, {
        durationSeconds,
        compact: compactRetry,
        auditorNotes: params.auditorNotes,
        learningContext,
        auditMode: params.auditMode,
        decisionHints,
      });
      const customEndpointConfig = loadCustomEndpointConfig();
      const activeCustomEndpoints = getActiveCustomEndpoints(customEndpointConfig);
      for (let epIdx = 0; epIdx < activeCustomEndpoints.length; epIdx++) {
        const ep = activeCustomEndpoints[epIdx];
        const hasMore = epIdx < activeCustomEndpoints.length - 1;
        stage(
          6,
          'Cross-check kesesuaian skrip',
          `Cabang A (teks/transkrip): mengaudit lewat ${ep.preset} (${ep.model}) [${epIdx + 1}/${activeCustomEndpoints.length}]...`
        );
        // Satu percobaan per entri: endpoint yang mati/limit langsung dialihkan ke
        // cadangan berikutnya di daftar, lalu ke Gemini bila semua entri gagal.
        try {
          const raw = await callCustomChatCompletion(ep, {
            systemPrompt: systemText,
            userPrompt: textBranchPrompt,
            signal,
            timeoutMs: 90_000,
            temperature: 0.1,
          });
          const parsed = tryParsePass2TextBranchJson(raw);
          if (!parsed) {
            throw new AnalyzeHttpError(
              'truncated_json: JSON Cabang A (custom endpoint) tidak dapat diuraikan.',
              502,
              'truncated_json'
            );
          }
          return parsed;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          const status = err instanceof CustomEndpointError ? err.status : undefined;
          const code = err instanceof CustomEndpointError ? err.code : 'custom_endpoint_failed';
          const rawMessage = err instanceof Error ? err.message : String(err || 'tidak diketahui');
          const maskedMessage = maskApiKeysInText(
            maskSecret(rawMessage, ep.apiKey),
            [apiKey]
          ).slice(0, 300);
          console.warn(
            `[EvalFallback] Custom endpoint #${epIdx + 1} (${ep.preset}/${ep.model}) Cabang A gagal (${code}${status ? `/${status}` : ''}): ${maskedMessage}`
          );
          stage(
            6,
            'Cross-check kesesuaian skrip',
            hasMore
              ? `Cabang A: ${ep.preset} (${ep.model}) gagal (${code}${status ? ` ${status}` : ''}). Mencoba cadangan berikutnya...`
              : `Cabang A: semua custom endpoint gagal (${code}${status ? ` ${status}` : ''}). Beralih otomatis ke Gemini...`
          );
        }
      }
      return await runGeminiTextBranch(textBranchPrompt);
    } finally {
      logEvalTimer('Stage 6 Branch A (text)', startedAt);
    }
  };
  const runVisualBranch = async (): Promise<Pass2VisualBranchJson> => {
    if (degradedVisualOnlySkip) {
      throw new AnalyzeHttpError(
        'Observasi visual dilewati sementara karena server visual Gemini sedang sibuk (503).',
        503,
        'gemini_visual_skipped_503'
      );
    }
    const startedAt = Date.now();
    try {
    const visualObservation = `${visualText}${visionTelemetry ? `\n\nTELEMETRI VISUAL OBJEKTIF (MEDIAPIPE)\n${visionTelemetry}` : ''}`;
    const rawJson = await executeWithModelBackoffRetry({
      attemptFn: async () => {
        const raw = await callDirectGemini({
          apiKey,
          modelPresetId,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  fileData: { fileUri, mimeType },
                },
                ...guideImageParts,
                {
                  text: buildPass2VisualBranchPrompt(guidesText, {
                    durationSeconds,
                    compact: compactRetry,
                    auditMode: params.auditMode,
                    visualObservation,
                  }),
                },
              ],
            },
          ],
          // Video resolusi rendah khusus gestur/timer yang terlihat; observasi Stage 3-4 menjadi konteks pendukung di prompt.
          mediaResolution: 'LOW',
          thinkingLevel: metadataThinkingLevel,
          processing,
          responseMimeType: 'application/json',
          responseJsonSchema: PASS2_VISUAL_BRANCH_SCHEMA,
          timeoutMs: 90_000,
          temperature: 0.1,
          signal,
          onWaitProgress: (sec) =>
            stage(
              6,
              'Cross-check kesesuaian skrip',
              `Cabang B (video resolusi rendah): mengamati senyum, eye contact, namaste/berdiri, seragam & timer... menunggu respons Gemini ${sec} dtk (timeout 90 dtk)...`
            ),
        });
        const parsed = tryParsePass2VisualBranchJson(raw);
        if (!parsed) {
          throw new AnalyzeHttpError(
            'truncated_json: JSON Cabang B (visual) tidak dapat diuraikan.',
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
    return tryParsePass2VisualBranchJson(rawJson) as Pass2VisualBranchJson;
    } finally {
      logEvalTimer('Stage 6 Branch B (visual)', startedAt);
    }
  };
  // Pre-check Decision-2 berjalan bersamaan dengan Cabang B; Cabang A menunggu hint
  // maksimal 10 dtk lalu tetap berjalan dengan/tanpa hint. Kegagalan helper selalu
  // menjadi string kosong sehingga alur Stage 6 lama tidak pernah terblokir.
  const decisionPrecheckStartedAt = Date.now();
  const decisionHintsPromise = runDecision2Precheck({
    apiKey,
    guidesText,
    transcriptText: audioText,
    signal,
  })
    .catch(() => '')
    .finally(() => logEvalTimer('Stage Decision-2 Precheck', decisionPrecheckStartedAt));
  const visualBranchPromise = runVisualBranch();
  const textBranchPromise = decisionHintsPromise.then((hints) => runTextBranch(hints));
  // Kedua cabang berjalan bersamaan; kegagalan satu cabang (sesudah retry internalnya)
  // dikembalikan sebagai error terstruktur ter-mask, bukan crash — AbortError tetap diteruskan.
  const [textOutcome, visualOutcome] = await Promise.all([
    textBranchPromise
      .then((value): BranchOutcome<Pass2TextBranchJson> => ({ ok: true, value }))
      .catch((err): BranchOutcome<Pass2TextBranchJson> => ({
        ok: false,
        error: toBranchError('A', err),
      })),
    visualBranchPromise
      .then((value): BranchOutcome<Pass2VisualBranchJson> => ({ ok: true, value }))
      .catch((err): BranchOutcome<Pass2VisualBranchJson> => ({
        ok: false,
        error: toBranchError('B', err),
      })),
  ]);
  if (!textOutcome.ok) {
    // Cabang A adalah pemilik transkrip/checklist/SLA: kegagalannya diteruskan sebagai
    // error terstruktur (status/code asli dipertahankan) agar rantai fallback model/key existing menanganinya.
    const aError = textOutcome.error;
    const extra = !visualOutcome.ok
      ? ` Cabang visual (Branch B) juga gagal: ${visualOutcome.error.message}`
      : '';
    throw new AnalyzeHttpError(
      `pass2_branch_a_failed: Cabang teks (Branch A) gagal setelah percobaan ulang. ${aError.message}${extra}`,
      aError.status,
      aError.code
    );
  }
  if (!visualOutcome.ok && (visualOutcome.error.status === 401 || visualOutcome.error.status === 403)) {
    // Kegagalan kredensial bukan kegagalan cabang lokal: teruskan agar rotasi key existing berjalan.
    throw new AnalyzeHttpError(
      `pass2_branch_b_failed: Cabang visual (Branch B) gagal (${visualOutcome.error.status}). ${visualOutcome.error.message}`,
      visualOutcome.error.status,
      visualOutcome.error.code
    );
  }
  const visualBranchError = visualOutcome.ok ? undefined : visualOutcome.error;
  if (visualBranchError) {
    stage(
      6,
      'Cross-check kesesuaian skrip',
      `Cabang visual (Branch B) gagal: ${visualBranchError.message} Hasil cabang teks tetap dipakai.`
    );
  }
  const merged = mergePass2BranchResults(
    textOutcome.value,
    visualOutcome.ok ? visualOutcome.value : null,
    { visualBranchError, durationSeconds }
  );
  const rawText = JSON.stringify(merged);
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
  model: string,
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

  // Prioritas "Cek Audio": Gemini Transcribe 1 sebagai transkripsi utama klip berpadding;
  // bila gagal, Dual-STT paralel (Deepgram + Groq) bila kedua kunci terisi, satu STT bila
  // hanya satu kunci terisi, lalu Gemini audio-only bila semua gagal/tidak ada kunci;
  // klip audio diberi padding +-4 dtk agar STT mendapat konteks sekitar tanpa halusinasi klip pendek.
  try {
    const primaryText = await transcribeWithGeminiTranscribe({
      sourceFile: file,
      startSec: paddedStartSec,
      endSec: paddedEndSec,
      guidesText,
      apiKey,
    });
    if (primaryText) return `[Engine: Gemini Transcribe 1]\n${primaryText}`;
  } catch {
    // Transkripsi utama gagal -> lanjut ke fallback Deepgram/Groq/Gemini di bawah.
  }

  let sttText = '';
  let engineTag: 'Dual-STT' | 'Groq Whisper' | 'Deepgram' | 'Gemini Audio' = 'Gemini Audio';
  const hasGroq = getCustomGroqKeys().length > 0;
  const hasDeepgram = getCustomDeepgramKeys().length > 0;
  const runGroq = () =>
    transcribeWithGroqWhisper({
      sourceFile: file,
      startSec: paddedStartSec,
      endSec: paddedEndSec,
      guidesText,
    });
  const runDeepgram = () =>
    transcribeWithDeepgram({
      sourceFile: file,
      startSec: paddedStartSec,
      endSec: paddedEndSec,
      guidesText,
    });
  if (hasGroq && hasDeepgram) {
    const [groqResult, deepgramResult] = await Promise.allSettled([runGroq(), runDeepgram()]);
    const groqText = groqResult.status === 'fulfilled' ? groqResult.value.trim() : '';
    const dgText = deepgramResult.status === 'fulfilled' ? deepgramResult.value.trim() : '';
    if (groqText && dgText) {
      sttText = `[TRANSKRIP A — DEEPGRAM NOVA-3 (Pembicara & Timestamp)]\n${dgText}\n\n[TRANSKRIP B — GROQ WHISPER LARGE-V3 (Pembanding Kata)]\n${groqText}`;
      engineTag = 'Dual-STT';
    } else if (dgText) {
      sttText = dgText;
      engineTag = 'Deepgram';
    } else if (groqText) {
      sttText = groqText;
      engineTag = 'Groq Whisper';
    } else {
      sttText = '';
    }
  } else if (hasGroq) {
    try {
      sttText = await runGroq();
      if (sttText) engineTag = 'Groq Whisper';
    } catch {
      sttText = '';
    }
  } else if (hasDeepgram) {
    try {
      sttText = await runDeepgram();
      if (sttText) engineTag = 'Deepgram';
    } catch {
      sttText = '';
    }
  }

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
    const modelLabel = getDirectModelLabel(model) || 'Gemini';
    const callGeminiText = (promptText: string) =>
      callDirectGemini({
        apiKey,
        modelPresetId: model,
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
    if (!sttText) {
      const geminiOut = (
        await withRetry(
          buildTargetedReverifyPrompt({ startSec, endSec, reason }, reason, guidesText)
        )
      ).trim();
      return `[Engine: Gemini Audio]\n${geminiOut}`;
    }
    try {
      const polished = (
        await withRetry(
          buildTranscriptPolishPrompt(sttText, {
            guidesText,
            startSec: paddedStartSec,
            endSec: paddedEndSec,
            targetStartSec: startSec,
            targetEndSec: endSec,
          })
        )
      ).trim();
      if (polished) return `[Engine: ${engineTag}]\n${polished}`;
      throw new Error('empty_response: Pemolesan transkrip STT tidak menghasilkan teks.');
    } catch {
      // Pemolesan gagal -> dengar ulang Gemini murni (tidak pernah menampilkan teks mentah STT).
      const geminiOut = (
        await withRetry(
          buildTargetedReverifyPrompt({ startSec, endSec, reason }, reason, guidesText)
        )
      ).trim();
      return `[Engine: Gemini Audio]\n${geminiOut}`;
    }
  } catch (err) {
    if (err instanceof Error) {
      err.message = maskApiKeysInText(err.message, [apiKey, ...getCustomDeepgramKeys(), ...getCustomGroqKeys()]);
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
    stageCheckpoint?: { visualText?: string; audioText?: string; visionTelemetry?: string };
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
  // Stage aktif terakhir (3-6 dari generateDirectContent) agar status retry backoff
  // tetap ter-update via onStageProgress, bukan hanya teks status.
  const activeStage: { n: 1 | 2 | 3 | 4 | 5 | 6 | 7; label: string } = params.stageCheckpoint?.audioText
    ? { n: 6, label: 'Cross-check kesesuaian skrip' }
    : params.stageCheckpoint?.visualText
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

    const readyFile = await waitDirectFileReady({
      initialFile,
      apiKey,
      onProgress: (pct) => onProgress(Math.round(18 + Math.max(0, pct - 42) * 0.25)),
      onStatus,
      signal,
    });

    // Stage 2b: ekstrak WAV 16kHz murni lalu unggah (audioFileUri); gagal ekstrak -> audio dari video.
    // Dilewati hanya bila Stage 1 mendeteksi visual_inspection; roleplay/hybrid tetap mengekstrak WAV.
    let readyAudioFile = readyFile;
    if (auditMode === 'visual_inspection') {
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

      try {
        const rawText = await executeWithModelBackoffRetry({
          attemptFn: () =>
            generateDirectContent({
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
              durationSeconds,
              compactRetry: false,
              thinkingLevel: params.thinkingLevel,
              stageCheckpoint: params.stageCheckpoint,
              onStatus,
              onProgress,
              onStageProgress: trackedOnStageProgress,
              signal,
            }),
          modelLabel,
          onStatus,
          onStageProgress: trackedOnStageProgress,
          stage: activeStage,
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
              durationSeconds,
              compactRetry: true,
              thinkingLevel: params.thinkingLevel,
              stageCheckpoint: params.stageCheckpoint,
              onStatus,
              onProgress,
              onStageProgress: trackedOnStageProgress,
              signal,
            });
            onProgress(100);
            onStatus('Selesai');
            return { rawText: compactText, usedModel: modelId, didFallback: isFallbackStep };
          } catch (compactErr) {
            if (compactErr instanceof DOMException && compactErr.name === 'AbortError') {
              throw compactErr;
            }
            if (i < chain.length - 1) continue;
          }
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
  const stageCheckpoint: { visualText?: string; audioText?: string; visionTelemetry?: string } = {};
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
    durationSeconds,
    guides,
    onProgress,
    onStatus,
    onStageChange,
    onStageProgress,
    onFallback,
    signal,
  } = params;
  const { initialModel } = params;

  const customApiKey = getCustomStoredApiKey();
  if (customApiKey) {
    return evaluateVideoDirect({
      apiKey: customApiKey,
      file,
      initialModel,
      userPrompt,
      isolateVoice,
      durationSeconds,
      guides,
      guidesText: params.guidesText,
      auditorNotes: params.auditorNotes,
      thinkingLevel: params.thinkingLevel,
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
              thinkingLevel: params.thinkingLevel,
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
              thinkingLevel: params.thinkingLevel,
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
            thinkingLevel: params.thinkingLevel,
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
    selectedModel,
    isolateVoice,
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

  type PrefetchSlot = { itemId: string; outcome: Promise<QueuePrefetchOutcome> };
  const prefetchRef: { current: PrefetchSlot | null } = { current: null };

  const startPrefetch = (fromIndex: number) => {
    if (prefetchRef.current || signal?.aborted) return;
    let nextIndex = fromIndex;
    while (nextIndex < items.length && !isEligible(items[nextIndex])) nextIndex++;
    if (nextIndex >= items.length) return;
    const nextItem = items[nextIndex];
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
    for (let idx = 0; idx < items.length; idx++) {
      if (signal?.aborted) break;
      const item = items[idx];
      if (!isEligible(item)) continue;
      const itemFile = item.file!;
      onActiveIndexChange?.(idx);

      let currentPrefetched: PrefetchedVideoUpload | undefined;
      // Deadline keras per-video 8 menit: controller ini terhubung ke signal antrean
      // dan selalu dibersihkan di finally, sehingga satu video tidak bisa menggantung
      // namun tetap cukup longgar untuk video panjang + fallback transkripsi/model.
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
      }, 480_000);
      let lastStageLabel = 'Inisialisasi';
      let lastStatusDetail = 'Memulai evaluasi...';
      const buildItemTimeoutMessage = () =>
        `Evaluasi video ini melebihi batas waktu 8 menit (terakhir di ${lastStageLabel}: "${lastStatusDetail}") dan dihentikan otomatis. Coba lagi atau periksa model/API key.`;

      try {
        // Pastikan durasi sudah terbaca untuk routing Auto
        let dur = item.durationSeconds;
        if (dur === null) {
          dur = await getVideoDurationSeconds(itemFile);
          patchItem(item.id, { durationSeconds: dur });
        }

        // Reset model awal sesuai aturan Auto (atau pilihan manual user) untuk tiap video
        const initialModel = resolveInitialModel(selectedModel, dur);

        patchItem(item.id, {
          status: 'uploading',
          statusDetail:
            isolateVoice && !item.alreadyFiltered ? 'Menyaring suara latar...' : 'Mengunggah Video...',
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
          // Balapan dengan signal per-video agar deadline 8 menit tetap berlaku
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
          startPrefetch(idx + 1);
        };

        const evalResult = await evaluateVideoViaServer({
          file: fileForUpload,
          selectedModel,
          initialModel,
          userPrompt,
          isolateVoice,
          durationSeconds: dur,
          guides,
          auditorNotes: auditorNotes?.trim() || undefined,
          thinkingLevel: params.thinkingLevel,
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
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (itemTimedOut && !signal?.aborted) {
            const timeoutMsg = buildItemTimeoutMessage();
            patchItem(item.id, {
              status: 'error',
              statusDetail: 'Waktu Habis',
              error: timeoutMsg,
            });
            onItemError?.(item, timeoutMsg);
            continue;
          }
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
        let msg = rawMsg;
        if (errStatus === 503 || lowerMsg.includes('high demand') || lowerMsg.includes('"code": 503') || lowerMsg.includes('unavailable')) {
          msg = 'Server Gemini sedang sibuk / antre tinggi (503). Ini gangguan sementara dari Google — coba lagi beberapa menit lagi atau pilih model lain.';
        } else if (errStatus === 429 || lowerMsg.includes('"code": 429') || lowerMsg.includes('resource_exhausted') || lowerMsg.includes('quota exceeded')) {
          msg = 'Kuota atau batas permintaan Gemini API penuh sementara (429). Tunggu sebentar, gunakan API key cadangan, atau pilih model lain.';
        } else if (errStatus === 413 || lowerMsg.includes('content too large') || lowerMsg.includes('payload too large')) {
          msg = 'Ukuran potongan file/audio melebihi batas server (413). Kompres video atau coba lagi.';
        } else if (errStatus === 500 || errStatus === 502 || errStatus === 504) {
          msg = `Terjadi gangguan sementara pada server Gemini (${errStatus}). Silakan coba lagi beberapa saat.`;
        } else if ((errStatus === 401 || errStatus === 403) && !lowerMsg.includes('api key tidak valid')) {
          msg = `API Key tidak valid atau akses ditolak (${errStatus}). Periksa konfigurasi API Key di menu Settings.`;
        }
        patchItem(item.id, { status: 'error', statusDetail: 'Gagal', error: msg });
        onItemError?.(item, msg);
      } finally {
        window.clearTimeout(itemDeadlineTimer);
        signal?.removeEventListener('abort', onQueueAbort);
        cleanupUnusedPrefetchedUpload(currentPrefetched);
      }

      // Jeda wajib antar-video agar panggilan analyze Gemini tidak berdekatan (cegah 429)
      if (idx < items.length - 1 && !signal?.aborted && interVideoDelayMs > 0) {
        const nextItem = items[idx + 1];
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
