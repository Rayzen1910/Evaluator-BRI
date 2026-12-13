import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import {
  ALL_MODEL_OPTIONS,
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
  buildBoundedGuidesText,
  buildPass1ObservePrompt,
  buildPass2AuditPrompt,
  formatDuration,
  formatGroqTranscript,
  isOpenRouterModel,
  maskApiKeyValues,
  postValidateEvaluationResult,
  tryParseEvalJson,
} from './evaluatorCore';

export * from './evaluatorCore';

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

export function saveCustomStoredApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) {
    safeSetItem(STORAGE_KEYS.CUSTOM_API_KEY, trimmed);
    safeRemoveItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY);
  } else {
    safeRemoveItem(STORAGE_KEYS.CUSTOM_API_KEY);
    safeRemoveItem(STORAGE_KEYS.API_KEY);
    safeRemoveItem(STORAGE_KEYS.LEGACY_API_KEY);
  }
}

export function getOpenRouterApiKey(): string {
  return (safeGetItem(STORAGE_KEYS.OPENROUTER_API_KEY) || '').trim();
}

export function saveOpenRouterApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) {
    safeSetItem(STORAGE_KEYS.OPENROUTER_API_KEY, trimmed);
  } else {
    safeRemoveItem(STORAGE_KEYS.OPENROUTER_API_KEY);
  }
}

export function getGroqApiKey(): string {
  return (safeGetItem(STORAGE_KEYS.GROQ_API_KEY) || '').trim();
}

export function saveGroqApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) {
    safeSetItem(STORAGE_KEYS.GROQ_API_KEY, trimmed);
  } else {
    safeRemoveItem(STORAGE_KEYS.GROQ_API_KEY);
  }
}

export function maskApiKeysInText(text: string): string {
  return maskApiKeyValues(text, [getOpenRouterApiKey(), getGroqApiKey(), getCustomStoredApiKey()]);
}

export function getUseServerDefaultKey(): boolean {
  return safeGetItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY) === '1';
}

export function setUseServerDefaultKey(enabled: boolean): void {
  if (enabled) {
    safeSetItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY, '1');
  } else {
    safeRemoveItem(STORAGE_KEYS.USE_SERVER_DEFAULT_KEY);
  }
}

function getApiKeyHeaders(): Record<string, string> {
  const key = getCustomStoredApiKey();
  return key ? { 'x-gemini-api-key': key } : {};
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const IDB_NAME = 'bri_roleplay_evaluator_db';
const IDB_STORE = 'weekly_guides';
const IDB_KEY = 'current_week';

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
    safeSetItem(STORAGE_KEYS.GUIDES, JSON.stringify(payload.guides));
  }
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

interface UploadedGeminiFile {
  name: string;
  uri?: string;
  mimeType?: string;
  state?: string;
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

const BACKOFF_DELAYS_SEC = [5, 10, 20] as const;

function getAnalyzeErrorStatus(err: unknown): number | undefined {
  if (err instanceof AnalyzeHttpError && typeof err.status === 'number') {
    return err.status;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const match = msg.match(/\b(400|401|402|403|408|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function isDailyQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /free-models-per-day|daily|per[\s_-]*day|rpd|day[\s_-]*limit|limit harian/i.test(msg);
}

/** Kegagalan permanen untuk sesi ini (kunci/kuota harian): retry OpenRouter percuma, langsung ke Gemini. */
function isOpenRouterHardFail(err: unknown): boolean {
  const status = getAnalyzeErrorStatus(err);
  if (status === 401 || status === 402) return true;
  if (status !== 429) return false;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /free-models-per-day|per[\s_-]*day|daily/i.test(msg);
}

/** Sisipkan transkrip Groq yang sudah dibuat sebagai konteks tambahan pada prompt fallback Gemini. */
function appendGroqTranscript(prompt: string, transcript?: string): string {
  const text = (transcript || '').trim();
  if (!text) return prompt;
  return (
    `${prompt}\n\n` +
    `TRANSKRIP WHISPER (Groq whisper-large-v3-turbo, timestamp [MM:SS]) — transkrip yang sudah dibuat sebelum fallback dari OpenRouter; gunakan sebagai konteks tambahan di samping audio/video:\n${text}\n`
  );
}

/**
 * Menjalankan permintaan analisis dengan retry exponential backoff (5s, 10s, 20s)
 * maksimal 3x pada model yang sama saat terjadi error HTTP 503, 429, atau 500.
 */
async function executeWithModelBackoffRetry(params: {
  attemptFn: () => Promise<string>;
  modelLabel: string;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
  shouldThrowImmediately?: (err: unknown) => boolean;
}): Promise<string> {
  const { attemptFn, modelLabel, onStatus, signal, shouldThrowImmediately } = params;

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      return await attemptFn();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;

      const status = getAnalyzeErrorStatus(err);
      if (
        status === 400 ||
        status === 401 ||
        status === 402 ||
        status === 403 ||
        isDailyQuotaError(err) ||
        shouldThrowImmediately?.(err)
      ) {
        throw err;
      }

      if (
        (status === 503 || status === 429 || status === 500) &&
        attempt < BACKOFF_DELAYS_SEC.length
      ) {
        const waitSec = BACKOFF_DELAYS_SEC[attempt];
        const reason =
          status === 429
            ? 'Kuota penuh (429)'
            : status === 500
              ? 'Gangguan server (500)'
              : 'Server sibuk (503)';

        for (let sec = waitSec; sec >= 1; sec--) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          onStatus(`${reason}, mencoba ulang otomatis (${attempt + 1}/3) dalam ${sec} dtk...`);
          await abortableDelay(1000, signal);
        }
        onStatus(`Mencoba ulang ${modelLabel} (${attempt + 1}/3)...`);
        continue;
      }

      throw err;
    }
  }
}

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
            `Gagal mengirim potongan video ke Gemini (${directRes.status}): ${errText.slice(0, 140)}`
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

async function streamModelAnalysis(params: {
  fileUri: string;
  mimeType: string;
  modelPresetId: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  compactRetry: boolean;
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

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }

    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() || '';

    for (const rawEvent of events) {
      const dataLines = rawEvent
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim());
      if (dataLines.length === 0) continue;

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
        continue;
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
          parsed.error || 'Terjadi kesalahan saat menganalisis video.',
          parsed.status,
          parsed.code
        );
      }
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

const DIRECT_MODEL_MAP: Record<
  string,
  { apiModel: string; thinkingLevel?: 'HIGH' | 'MEDIUM' | 'LOW' }
> = {
  'gemini-4-hydrogen': { apiModel: 'gemini-4-hydrogen', thinkingLevel: 'HIGH' },
  'gemini-4-hydrogen-fast': { apiModel: 'gemini-4-hydrogen', thinkingLevel: 'MEDIUM' },
  'gemini-3.8-flash': { apiModel: 'gemini-3.8-flash', thinkingLevel: 'LOW' },
  'gemini-3.6-flash': { apiModel: 'gemini-3.6-flash' },
};

async function uploadDirectWithApiKey(params: {
  file: File;
  apiKey: string;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { file, apiKey, onProgress, onStatus, signal } = params;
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
    if (startRes.status === 400 || startRes.status === 401 || startRes.status === 403) {
      throw new Error(
        `API Key tidak valid atau akses ditolak (${startRes.status}). Periksa Gemini API Key Anda di Settings > Konfigurasi API Key.`
      );
    }
    throw new Error(`Gagal memulai unggahan ke Gemini (${startRes.status}).`);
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
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('POST', uploadUrl, true);
    xhr.setRequestHeader('X-Goog-Upload-Offset', '0');
    xhr.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(40, Math.round((ev.loaded / ev.total) * 40)));
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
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
        reject(new Error(`Gagal mengunggah video ke Gemini (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Koneksi terputus saat mengunggah video ke Gemini.'));
    };

    xhr.send(file);
  });
}

async function waitDirectFileReady(params: {
  initialFile: UploadedGeminiFile;
  apiKey: string;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<UploadedGeminiFile> {
  const { initialFile, apiKey, onProgress, onStatus, signal } = params;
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
      `https://generativelanguage.googleapis.com/v1beta/${current.name}?key=${encodeURIComponent(apiKey)}`,
      { signal }
    );
    if (!statusRes.ok) {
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

function containsVideoMetadata(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsVideoMetadata);
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(
      ([key, val]) => key === 'videoMetadata' || containsVideoMetadata(val)
    );
  }
  return false;
}

function stripVideoMetadata<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripVideoMetadata(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key !== 'videoMetadata') out[key] = stripVideoMetadata(val);
    }
    return out as T;
  }
  return value;
}

async function generateDirectContent(params: {
  apiKey: string;
  fileUri: string;
  mimeType: string;
  modelPresetId: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  compactRetry: boolean;
  onStatus?: (status: string) => void;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    apiKey,
    fileUri,
    mimeType,
    modelPresetId,
    userPrompt,
    isolateVoice,
    durationSeconds,
    compactRetry,
    onStatus,
    onProgress,
    signal,
  } = params;

  const spec = DIRECT_MODEL_MAP[modelPresetId] || DIRECT_MODEL_MAP['gemini-4-hydrogen'];
  const systemText = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;
  const thinkingLevel: 'HIGH' | 'MEDIUM' | 'LOW' | undefined = spec.thinkingLevel
    ? compactRetry
      ? 'LOW'
      : spec.thinkingLevel
    : undefined;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    spec.apiModel
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const callGemini = async (options: {
    contents: unknown[];
    systemInstruction?: string;
    mediaResolution?: 'HIGH' | 'MEDIUM' | 'LOW';
    thinkingLevel?: 'HIGH' | 'MEDIUM' | 'LOW';
    responseMimeType?: string;
    responseJsonSchema?: unknown;
    temperature: number;
  }): Promise<string> => {
    const buildBody = (
      contents: unknown[],
      mediaResolution: 'HIGH' | 'MEDIUM' | 'LOW' | undefined,
      thinking: 'HIGH' | 'MEDIUM' | 'LOW' | undefined,
      responseJsonSchema: unknown
    ) => {
      const generationConfig: Record<string, unknown> = {
        temperature: options.temperature,
      };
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
      return JSON.stringify({
        ...(options.systemInstruction
          ? { systemInstruction: { parts: [{ text: options.systemInstruction }] } }
          : {}),
        contents,
        generationConfig,
      });
    };

    const request = async (body: string): Promise<string> => {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new AnalyzeHttpError(
          errBody.slice(0, 180) || `Gemini API Error (${res.status})`,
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
      return rawText;
    };

    // Fallback aman bertahap: buang videoMetadata (fps) bila ditolak, buang responseJsonSchema bila ditolak,
    // mediaResolution (Pass 1 mulai HIGH) -> MEDIUM -> LOW, dan thinking -> (tanpa thinking).
    let curContents = options.contents;
    let curHasVideoMetadata = containsVideoMetadata(curContents);
    let curMedia = options.mediaResolution;
    let curThinking = options.thinkingLevel ?? thinkingLevel;
    let curSchema = options.responseJsonSchema;
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(buildBody(curContents, curMedia, curThinking, curSchema));
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const status = getAnalyzeErrorStatus(err);
        if (status !== 400 && status !== 404) throw err;
        const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
        let degraded = false;
        const videoMetadataIssue =
          curHasVideoMetadata &&
          (msg.includes('videometadata') ||
            msg.includes('video_metadata') ||
            msg.includes('fps') ||
            msg.includes('invalid argument'));
        if (videoMetadataIssue) {
          // fps ditolak model/tier ini: coba lagi tanpa videoMetadata, kualitas lain tetap.
          curContents = stripVideoMetadata(curContents);
          curHasVideoMetadata = false;
          degraded = true;
        } else {
          const schemaIssue =
            Boolean(curSchema) &&
            (msg.includes('responsejsonschema') ||
              msg.includes('response_json_schema') ||
              msg.includes('schema') ||
              msg.includes('invalid argument'));
          if (schemaIssue) {
            curSchema = undefined;
            degraded = true;
          }
          const mediaIssue =
            Boolean(curMedia) &&
            (msg.includes('media') || msg.includes('resolution') || msg.includes('invalid argument'));
          if (mediaIssue) {
            if (curMedia === 'HIGH') {
              curMedia = 'MEDIUM';
              degraded = true;
            } else if (curMedia === 'MEDIUM') {
              curMedia = 'LOW';
              degraded = true;
            }
          }
          const thinkingIssue =
            Boolean(curThinking) &&
            (msg.includes('thinking') || msg.includes('invalid argument'));
          if (thinkingIssue) {
            if (curThinking === 'HIGH') {
              curThinking = 'MEDIUM';
              degraded = true;
            } else if (curThinking === 'MEDIUM') {
              curThinking = undefined;
              degraded = true;
            } else if (curThinking === 'LOW') {
              curThinking = undefined;
              degraded = true;
            }
          }
        }
        if (!degraded || attempt >= 5) throw err;
      }
    }
  };

  // PASS 1 — observasi video/audio murni tanpa skrip (fileData sebelum prompt teks).
  onStatus?.('Tahap 1/2: Menyusun transkrip audio & visual...');
  const pass1ThinkingLevel: 'HIGH' | 'MEDIUM' =
    modelPresetId === 'gemini-4-hydrogen' ? 'HIGH' : 'MEDIUM';
  const pass1UseFps2 =
    durationSeconds != null &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    durationSeconds <= 180;
  const pass1Text = (
    await callGemini({
      contents: [
        {
          role: 'user',
          parts: [
            {
              fileData: { fileUri, mimeType },
              ...(pass1UseFps2 ? { videoMetadata: { fps: 2 } } : {}),
            },
            { text: buildPass1ObservePrompt({ isolateVoice, durationSeconds }) },
          ],
        },
      ],
      mediaResolution: 'HIGH',
      thinkingLevel: pass1ThinkingLevel,
      temperature: 0.1,
    })
  ).trim();

  if (!pass1Text) {
    throw new AnalyzeHttpError(
      'empty_response: Tahap 1 (observasi video) tidak menghasilkan transkrip.',
      502,
      'empty_response'
    );
  }

  // PASS 2 — audit skrip berbasis teks saja (observasi Pass 1 + panduan resmi).
  onStatus?.('Tahap 2/2: Mengaudit kesesuaian skrip...');
  onProgress?.(92);

  const rawText = (
    await callGemini({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: buildPass2AuditPrompt(pass1Text, userPrompt, {
                durationSeconds,
                compact: compactRetry,
              }),
            },
          ],
        },
      ],
      systemInstruction: systemText,
      responseMimeType: 'application/json',
      responseJsonSchema: PASS2_RESPONSE_SCHEMA,
      temperature: 0.1,
    })
  ).trim();

  onProgress?.(98);
  return postValidateRawText(rawText, durationSeconds);
}

function encodeWavMono16(buffer: AudioBuffer): Blob {
  const samples = buffer.getChannelData(0);
  const sampleRate = buffer.sampleRate;
  const out = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(out);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([out], { type: 'audio/wav' });
}

/** Ekstrak audio video di browser menjadi WAV 16kHz mono untuk Groq Whisper. */
async function extractAudioWav16kMono(file: File, signal?: AbortSignal): Promise<Blob> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) throw new Error('Web Audio API tidak tersedia di browser ini untuk transkripsi Groq.');
  const decodeCtx = new AudioCtx();
  try {
    const decoded = await decodeCtx.decodeAudioData(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const sampleRate = 16000;
    const offline = new OfflineAudioContext(
      1,
      Math.max(1, Math.ceil(decoded.duration * sampleRate)),
      sampleRate
    );
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    return encodeWavMono16(await offline.startRendering());
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error(
      maskApiKeysInText(
        `Gagal mengekstrak audio dari video untuk transkripsi Groq Whisper: ${err instanceof Error ? err.message : String(err || '')}`
      )
    );
  } finally {
    void decodeCtx.close().catch(() => {});
  }
}

// shortcut: single WAV upload, no chunking — upgrade if videos exceed Groq's 25 MB limit.
async function transcribeVideoWithGroq(
  file: File,
  groqApiKey: string,
  signal?: AbortSignal
): Promise<string> {
  const wav = await extractAudioWav16kMono(file, signal);
  const form = new FormData();
  form.append('file', wav, 'audio.wav');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'id');
  form.append('response_format', 'verbose_json');
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${groqApiKey}` },
    body: form,
  });
  const bodyText = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? 'Groq API Key tidak valid atau akses ditolak. Periksa kembali di menu Settings > Konfigurasi API Key (Groq). '
        : '';
    throw new AnalyzeHttpError(
      maskApiKeysInText(`Groq Whisper error (${res.status}): ${hint}${bodyText.slice(0, 500)}`),
      res.status
    );
  }
  let parsed: { text?: string; segments?: Array<{ start?: number; end?: number; text?: string }> };
  try {
    parsed = JSON.parse(bodyText) as typeof parsed;
  } catch {
    throw new AnalyzeHttpError('empty_response: Respons Groq Whisper bukan JSON valid.', 502, 'empty_response');
  }
  return formatGroqTranscript(parsed);
}

/** Sampel sampai 12 frame JPEG tersebar merata (tengah tiap segmen) via <video>+<canvas>. */
async function sampleVideoFrames(
  file: File,
  durationSeconds: number | null | undefined,
  signal?: AbortSignal
): Promise<Array<{ url: string; atSec: number }>> {
  if (typeof document === 'undefined') throw new Error('Browser tidak mendukung pengambilan frame video.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Gagal membaca video untuk pengambilan frame.'));
      video.src = url;
    });
    const duration =
      durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds
        : video.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('Durasi video tidak terbaca untuk pengambilan frame.');
    }
    const count = 12;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D tidak tersedia untuk pengambilan frame.');
    const frames: Array<{ url: string; atSec: number }> = [];
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const atSec = Math.min(duration * ((i + 0.5) / count), Math.max(0, duration - 0.1));
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('Timeout saat mengambil frame video.')), 8000);
        video.onseeked = () => {
          window.clearTimeout(timer);
          resolve();
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('Gagal membaca video untuk pengambilan frame.'));
        };
        video.currentTime = atSec;
      });
      const srcW = video.videoWidth || 640;
      const srcH = video.videoHeight || 360;
      const scale = Math.min(1, 768 / srcW);
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ url: canvas.toDataURL('image/jpeg', 0.7), atSec });
    }
    return frames;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Evaluasi langsung via OpenRouter (:free, saldo $0). Video TIDAK dikirim mentah:
 * audio ditranskripsi di browser via Groq Whisper, lalu OpenRouter menerima
 * transkrip bertimestamp + sampai 12 frame image_url bersama SYSTEM_INSTRUCTION_V6
 * dan panduan terbatas (buildBoundedGuidesText); respons diparsing menjadi GeminiEvalJson.
 */
export async function evaluateVideoOpenRouter(params: {
  apiKey?: string;
  groqApiKey?: string;
  file: File;
  initialModel: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  guides?: GuideItem[];
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
  signal?: AbortSignal;
  /** Transkrip Groq yang sudah dibuat percobaan sebelumnya; bila ada, transkripsi dilewati. */
  transcript?: string;
  onTranscript?: (transcript: string) => void;
  /** Mode Auto: gagal 401/402/429 kuota harian langsung dilempar tanpa backoff retry. */
  failFastOnHardFail?: boolean;
}): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    file,
    initialModel,
    userPrompt,
    isolateVoice,
    durationSeconds,
    guides,
    onProgress,
    onStatus,
    onStageChange,
    signal,
  } = params;
  const apiKey = (params.apiKey || '').trim() || getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error(
      'API Key OpenRouter belum diisi. Isi di menu Settings > Konfigurasi API Key (OpenRouter), lalu coba lagi.'
    );
  }
  const groqApiKey = (params.groqApiKey || '').trim() || getGroqApiKey();
  if (!groqApiKey) {
    throw new Error(
      'Groq API Key belum diisi. Model OpenRouter :free butuh transkrip Groq Whisper (bukan upload video mentah) agar bisa jalan dengan saldo $0. Isi Groq API Key di menu Settings > Konfigurasi API Key (Groq), lalu coba lagi.'
    );
  }

  const modelLabel = ALL_MODEL_OPTIONS.find((m) => m.id === initialModel)?.label || initialModel;
  const systemText = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;
  // userPrompt dari App biasanya sudah memuat buildBoundedGuidesText(guides);
  // guard dedupe ini hanya menambahkannya bila caller belum menyertakannya.
  const guidesText = guides?.length ? buildBoundedGuidesText(guides) : '';
  const textPrompt =
    guidesText && !userPrompt.includes(guidesText.slice(0, 80))
      ? `${userPrompt}\n\nKUMPULAN PANDUAN / SKRIP ROLEPLAY MINGGU INI:\n${guidesText}`
      : userPrompt;

  onStageChange?.('analyzing');
  let transcript = (params.transcript || '').trim();
  if (!transcript) {
    onStatus('Mengekstrak audio & mentranskripsi dengan Groq Whisper...');
    onProgress(35);
    transcript = await transcribeVideoWithGroq(file, groqApiKey, signal);
  }
  params.onTranscript?.(transcript);
  onStatus('Mengambil frame video untuk OpenRouter...');
  onProgress(50);
  const frames = await sampleVideoFrames(file, durationSeconds, signal);
  onStatus(`Menganalisis (${modelLabel})...`);
  onProgress(60);
  const frameLines = frames
    .map((frame, index) => `Frame ${index + 1}: ${formatDuration(frame.atSec)}`)
    .join('\n');
  const userText =
    `${textPrompt}\n\n` +
    `TRANSKRIP WHISPER (Groq whisper-large-v3-turbo, timestamp [MM:SS]):\n${transcript || '(transkrip kosong)'}\n\n` +
    `FRAME VIDEO TERLAMPIR (JPEG, urutan waktu):\n${frameLines}\n` +
    'Nilai gestur, ekspresi, dan kepatuhan visual hanya dari frame tersebut; nilai ucapan dari transkrip bertimestamp di atas.';

  const rawText = await executeWithModelBackoffRetry({
    attemptFn: async () => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: initialModel,
          temperature: 0.1,
          messages: [
            { role: 'system', content: systemText },
            {
              role: 'user',
              content: [
                { type: 'text', text: userText },
                ...frames.map((frame) => ({
                  type: 'image_url',
                  image_url: { url: frame.url },
                })),
              ],
            },
          ],
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        const hint =
          res.status === 401 || res.status === 403
            ? 'API Key OpenRouter tidak valid atau akses ditolak. Periksa kembali di menu Settings > Konfigurasi API Key (OpenRouter). '
            : '';
        throw new AnalyzeHttpError(
          maskApiKeysInText(`OpenRouter error (${res.status}): ${hint}${bodyText.slice(0, 500)}`),
          res.status
        );
      }

      let content = '';
      try {
        const parsed = JSON.parse(bodyText) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
        const rawContent = parsed.choices?.[0]?.message?.content;
        content = Array.isArray(rawContent)
          ? rawContent
              .map((part) =>
                part && typeof part === 'object' && 'text' in part
                  ? String((part as { text?: unknown }).text || '')
                  : ''
              )
              .join('')
          : String(rawContent || '');
      } catch {
        throw new AnalyzeHttpError(
          'empty_response: Respons OpenRouter bukan JSON valid.',
          502,
          'empty_response'
        );
      }

      const evalJson = tryParseEvalJson(content);
      if (!evalJson) {
        throw new AnalyzeHttpError(
          maskApiKeysInText('empty_response: Respons OpenRouter kosong atau bukan JSON evaluasi yang valid.'),
          502,
          'empty_response'
        );
      }
      return postValidateRawText(JSON.stringify(evalJson), durationSeconds);
    },
    modelLabel,
    onStatus,
    signal,
    shouldThrowImmediately: params.failFastOnHardFail ? isOpenRouterHardFail : undefined,
  });

  onProgress(100);
  onStatus('Selesai');
  return { rawText, usedModel: initialModel, didFallback: false };
}

async function evaluateVideoDirect(params: {
  apiKey: string;
  file: File;
  initialModel: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  guides?: GuideItem[];
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
  onFallback?: (modelId: string) => void;
  signal?: AbortSignal;
  /** Transkrip Groq dari percobaan OpenRouter yang gagal; disisipkan ke prompt Gemini. */
  transcript?: string;
}): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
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
    onFallback,
    signal,
  } = params;
  // Prompt Gemini (rantai getModelFallbackChain) membawa transkrip Groq bila OpenRouter sudah ditranskripsi.
  const effectivePrompt = appendGroqTranscript(userPrompt, params.transcript);

  if (isOpenRouterModel(initialModel)) {
    return evaluateVideoOpenRouter({
      file,
      initialModel,
      userPrompt,
      isolateVoice,
      durationSeconds,
      guides,
      onProgress,
      onStatus,
      onStageChange,
      signal,
    });
  }

  onStatus('Mengunggah Video...');
  onStageChange?.('uploading');

  let uploadedFileName: string | undefined;

  try {
    const initialFile = await uploadDirectWithApiKey({
      file,
      apiKey,
      onProgress,
      onStatus,
      signal,
    });
    uploadedFileName = initialFile.name;

    const readyFile = await waitDirectFileReady({
      initialFile,
      apiKey,
      onProgress,
      onStatus,
      signal,
    });

    const chain = getModelFallbackChain(initialModel);
    let lastErrorMessage = '';

    for (let i = 0; i < chain.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const modelId = chain[i];
      const modelLabel = FREE_GEMINI_MODELS.find((m) => m.id === modelId)?.label || modelId;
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
            generateDirectContent({
              apiKey,
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              modelPresetId: modelId,
              userPrompt: effectivePrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: false,
              onStatus,
              onProgress,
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

        if (status === 400 || status === 401 || status === 403) {
          throw new Error(
            `API Key tidak valid atau akses ditolak (Error ${status}). Periksa Gemini API Key Anda di menu Settings > Konfigurasi API Key.`
          );
        }

        const rawMsg = err instanceof Error ? err.message : String(err || '');
        if (
          code === 'truncated_json' ||
          code === 'empty_response' ||
          rawMsg.includes('truncated_json') ||
          rawMsg.includes('empty_response')
        ) {
          lastErrorMessage = `Output ${modelLabel} terpotong/kosong pada video panjang.`;
          try {
            onStageChange?.('fallback');
            onStatus(`Meringkas output ${modelLabel}...`);
            onProgress(92);
            const compactText = await generateDirectContent({
              apiKey,
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              modelPresetId: modelId,
              userPrompt: effectivePrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: true,
              onStatus,
              onProgress,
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
          lastErrorMessage =
            status === 429 || status === 503
              ? `Model ${modelLabel} sedang sibuk / kuota penuh (${status}).`
              : `Koneksi/waktu analisis ${modelLabel} terputus (${status || 'timeout'}).`;
          if (i < chain.length - 1) continue;
        } else {
          throw err;
        }
      }
    }

    const lowestModelId = chain[chain.length - 1] || 'gemini-3.6-flash';
    const lowestLabel = FREE_GEMINI_MODELS.find((m) => m.id === lowestModelId)?.label || lowestModelId;
    onStageChange?.('fallback');
    onFallback?.(lowestModelId);

    for (let sec = 60; sec >= 1; sec--) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      onStatus(`Semua model sedang sibuk. Mencoba lagi (${lowestLabel}) dalam ${sec} dtk...`);
      await abortableDelay(1000, signal);
    }

    onStatus(`Mencoba ulang (${lowestLabel})...`);
    onProgress(90);
    const retryText = await generateDirectContent({
      apiKey,
      fileUri: readyFile.uri!,
      mimeType: readyFile.mimeType || file.type || 'video/mp4',
      modelPresetId: lowestModelId,
      userPrompt: effectivePrompt,
      isolateVoice,
      durationSeconds,
      compactRetry: true,
      onStatus,
      onProgress,
      signal,
    });
    onProgress(100);
    onStatus('Selesai');
    return { rawText: retryText, usedModel: lowestModelId, didFallback: true };
  } finally {
    if (uploadedFileName) {
      void fetch(
        `https://generativelanguage.googleapis.com/v1beta/${uploadedFileName}?key=${encodeURIComponent(apiKey)}`,
        { method: 'DELETE', keepalive: true }
      ).catch(() => {});
    }
  }
}

export async function evaluateVideoViaServer(params: {
  file: File;
  selectedModel: string;
  initialModel: string;
  userPrompt: string;
  isolateVoice?: boolean;
  durationSeconds?: number | null;
  guides?: GuideItem[];
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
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
    onFallback,
    signal,
  } = params;
  let { initialModel } = params;
  let groqTranscript = '';

  if (isOpenRouterModel(initialModel)) {
    if (params.selectedModel !== 'auto') {
      return evaluateVideoOpenRouter({
        file,
        initialModel,
        userPrompt,
        isolateVoice,
        durationSeconds,
        guides,
        onProgress,
        onStatus,
        onStageChange,
        signal,
      });
    }
    // Auto + OpenRouter & Groq terisi: Muse Ember -> Nemotron -> Gemini.
    // 401/402/429 free-models-per-day: langsung ke Gemini, tanpa mencoba model OpenRouter berikutnya.
    const orChain = getModelFallbackChain(initialModel).filter(isOpenRouterModel);
    for (let i = 0; i < orChain.length; i++) {
      try {
        const result = await evaluateVideoOpenRouter({
          file,
          initialModel: orChain[i],
          userPrompt,
          isolateVoice,
          durationSeconds,
          guides,
          onProgress,
          onStatus,
          onStageChange,
          signal,
          transcript: groqTranscript || undefined,
          onTranscript: (text) => {
            groqTranscript = text;
          },
          failFastOnHardFail: true,
        });
        return { ...result, didFallback: i > 0 };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        onStageChange?.('fallback');
        if (isOpenRouterHardFail(err)) {
          onFallback?.('gemini-4-hydrogen');
          onStatus('OpenRouter tidak tersedia (kuota harian/saldo/kunci), beralih ke Gemini...');
          break;
        }
        if (i < orChain.length - 1) onFallback?.(orChain[i + 1]);
      }
    }
    // getModelFallbackChain('gemini-4-hydrogen') = hydrogen -> hydrogen-fast -> 3.8-flash -> 3.6-flash.
    initialModel = 'gemini-4-hydrogen';
  }

  const customApiKey = getCustomStoredApiKey();
  if (customApiKey) {
    return evaluateVideoDirect({
      apiKey: customApiKey,
      file,
      initialModel,
      userPrompt,
      isolateVoice,
      durationSeconds,
      onProgress,
      onStatus,
      onStageChange,
      onFallback,
      signal,
      transcript: groqTranscript || undefined,
    });
  }

  const geminiUserPrompt = appendGroqTranscript(userPrompt, groqTranscript);

  onStatus('Mengunggah Video...');
  onStageChange?.('uploading');

  let uploadedFileName: string | undefined;

  try {
    const initialFile = await uploadResumableToGemini({
      file,
      onProgress,
      onStatus,
      signal,
    });
    uploadedFileName = initialFile.name;

    const readyFile = await waitForGeminiFileReady({
      initialFile,
      onProgress,
      onStatus,
      signal,
    });

    const chain = getModelFallbackChain(initialModel);
    let lastErrorMessage = '';

    for (let i = 0; i < chain.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const modelId = chain[i];
      const modelLabel = FREE_GEMINI_MODELS.find((m) => m.id === modelId)?.label || modelId;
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
              userPrompt: geminiUserPrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: false,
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

        if (status === 400 || status === 401 || status === 403) {
          throw new Error(
            `API Key tidak valid atau akses ditolak (Error ${status}). Periksa Gemini API Key Anda di menu Settings > Konfigurasi API Key.`
          );
        }

        const rawMsg = err instanceof Error ? err.message : String(err || '');

        if (
          code === 'truncated_json' ||
          code === 'empty_response' ||
          rawMsg.includes('truncated_json') ||
          rawMsg.includes('empty_response')
        ) {
          lastErrorMessage = `Output ${modelLabel} terpotong/kosong pada video panjang.`;
          try {
            onStageChange?.('fallback');
            onStatus(`Meringkas output ${modelLabel}...`);
            onProgress(92);
            const compactText = await streamModelAnalysis({
              fileUri: readyFile.uri!,
              mimeType: readyFile.mimeType || file.type || 'video/mp4',
              modelPresetId: modelId,
              userPrompt: geminiUserPrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: true,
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
            userPrompt: geminiUserPrompt,
            isolateVoice,
            durationSeconds,
            compactRetry: true,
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
