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

function isRetryableClientError(err: unknown): boolean {
  const status = err instanceof AnalyzeHttpError ? err.status : undefined;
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
        lastErr = err instanceof Error ? err : new Error('Koneksi terputus saat mengunggah video.');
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

async function streamModelAnalysis(params: {
  fileUri: string;
  mimeType: string;
  modelPresetId: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number | null;
  compactRetry: boolean;
  onProgress: (pct: number) => void;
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
    if (json.rawText) return json.rawText;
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
      };
      try {
        parsed = JSON.parse(dataLines.join('\n')) as typeof parsed;
      } catch {
        continue;
      }

      if (parsed.type === 'progress') {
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

  return resultText;
}

export async function evaluateVideoViaServer(params: {
  file: File;
  selectedModel: string;
  initialModel: string;
  userPrompt: string;
  isolateVoice?: boolean;
  durationSeconds?: number | null;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  onStageChange?: (stage: 'uploading' | 'analyzing' | 'fallback') => void;
  onFallback?: (modelId: string) => void;
  signal?: AbortSignal;
}): Promise<{ rawText: string; usedModel: string; didFallback: boolean }> {
  const {
    file,
    initialModel,
    userPrompt,
    isolateVoice = true,
    durationSeconds,
    onProgress,
    onStatus,
    onStageChange,
    onFallback,
    signal,
  } = params;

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
        const rawText = await streamModelAnalysis({
          fileUri: readyFile.uri!,
          mimeType: readyFile.mimeType || file.type || 'video/mp4',
          modelPresetId: modelId,
          userPrompt,
          isolateVoice,
          durationSeconds,
          compactRetry: false,
          onProgress,
          signal,
        });
        onProgress(100);
        onStatus('Selesai');
        return { rawText, usedModel: modelId, didFallback: isFallbackStep };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;

        const status = err instanceof AnalyzeHttpError ? err.status : undefined;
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
              userPrompt,
              isolateVoice,
              durationSeconds,
              compactRetry: true,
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
            userPrompt,
            isolateVoice,
            durationSeconds,
            compactRetry: true,
            onProgress,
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
