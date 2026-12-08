import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import {
  GuideItem,
  safeRemoveItem,
  safeGetItem,
  safeSetItem,
  STORAGE_KEYS,
  StoredGuidesPayload,
} from './evaluatorCore';

export * from './evaluatorCore';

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

const CHUNK_UPLOAD_THRESHOLD_BYTES = 3 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB aman di Cloud Run (32MB limit) maupun proxy HTTP

async function uploadSingleShotVideo(params: {
  file: File;
  initialModel: string;
  userPrompt: string;
  isolateVoice?: boolean;
  durationSeconds?: number | null;
  onProgress: (pct: number) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const { file, initialModel, userPrompt, isolateVoice, durationSeconds, onProgress, signal } = params;

  const formData = new FormData();
  formData.append('video', file);
  formData.append('initialModel', initialModel);
  formData.append('userPrompt', userPrompt);
  formData.append('isolateVoice', String(Boolean(isolateVoice)));
  if (durationSeconds && Number.isFinite(durationSeconds)) {
    formData.append('durationSeconds', String(Math.round(durationSeconds)));
  }

  return await new Promise<string>((resolve, reject) => {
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

    xhr.open('POST', '/api/evaluate/start', true);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(Math.min(30, Math.round((ev.loaded / ev.total) * 30)));
      }
    };
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      try {
        const parsed = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300 && parsed.jobId) {
          resolve(parsed.jobId as string);
        } else {
          reject(new Error(parsed.error || `Gagal memulai evaluasi (${xhr.status}).`));
        }
      } catch {
        reject(new Error(`Respon server tidak valid (${xhr.status}).`));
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
    xhr.send(formData);
  });
}

async function uploadChunkedVideo(params: {
  file: File;
  initialModel: string;
  userPrompt: string;
  isolateVoice?: boolean;
  durationSeconds?: number | null;
  onProgress: (pct: number) => void;
  onStatus: (status: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const { file, initialModel, userPrompt, isolateVoice, durationSeconds, onProgress, onStatus, signal } = params;
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

  const initRes = await fetch('/api/evaluate/chunk-init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || 'video/mp4',
      totalSize: file.size,
      totalChunks,
    }),
    signal,
  });
  const initData = (await initRes.json().catch(() => ({}))) as { uploadId?: string; error?: string };
  if (!initRes.ok || !initData.uploadId) {
    throw new Error(initData.error || `Gagal menyiapkan unggah bertahap (${initRes.status}).`);
  }

  const uploadId = initData.uploadId;

  for (let index = 0; index < totalChunks; index++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const start = index * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const chunkBlob = file.slice(start, end);

    onStatus(`Mengunggah Video (${index + 1}/${totalChunks})...`);

    let uploaded = false;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const fd = new FormData();
        fd.append('chunkIndex', String(index));
        fd.append('chunk', chunkBlob, `part-${index}.bin`);

        const chunkRes = await fetch(`/api/evaluate/chunk/${encodeURIComponent(uploadId)}`, {
          method: 'POST',
          body: fd,
          signal,
        });
        const chunkData = (await chunkRes.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (chunkRes.ok && chunkData.ok) {
          uploaded = true;
          break;
        }
        lastErr = new Error(chunkData.error || `Gagal unggah bagian ${index + 1} (${chunkRes.status}).`);
        if (chunkRes.status >= 400 && chunkRes.status < 500 && chunkRes.status !== 408 && chunkRes.status !== 429) {
          break;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        lastErr = err instanceof Error ? err : new Error('Koneksi terputus saat mengunggah bagian video.');
      }
      await abortableDelay(800 * (attempt + 1), signal);
    }

    if (!uploaded) {
      throw lastErr || new Error(`Gagal mengunggah video pada bagian ${index + 1}/${totalChunks}.`);
    }

    onProgress(Math.min(35, Math.round(((index + 1) / totalChunks) * 35)));
  }

  onStatus('Menyatukan file video di server...');
  const completeRes = await fetch(`/api/evaluate/chunk-complete/${encodeURIComponent(uploadId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      initialModel,
      userPrompt,
      isolateVoice: Boolean(isolateVoice),
      durationSeconds: durationSeconds && Number.isFinite(durationSeconds) ? Math.round(durationSeconds) : undefined,
    }),
    signal,
  });
  const completeData = (await completeRes.json().catch(() => ({}))) as { jobId?: string; error?: string };
  if (!completeRes.ok || !completeData.jobId) {
    throw new Error(completeData.error || `Gagal memproses file video (${completeRes.status}).`);
  }

  return completeData.jobId;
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
    isolateVoice,
    durationSeconds,
    onProgress,
    onStatus,
    onStageChange,
    onFallback,
    signal,
  } = params;

  onStatus('Mengunggah Video...');
  onStageChange?.('uploading');

  const jobId =
    file.size > CHUNK_UPLOAD_THRESHOLD_BYTES
      ? await uploadChunkedVideo({
          file,
          initialModel,
          userPrompt,
          isolateVoice,
          durationSeconds,
          onProgress,
          onStatus,
          signal,
        })
      : await uploadSingleShotVideo({
          file,
          initialModel,
          userPrompt,
          isolateVoice,
          durationSeconds,
          onProgress,
          signal,
        });

  const handleCancelOnServer = () => {
    void fetch(`/api/evaluate/cancel/${encodeURIComponent(jobId)}`, { method: 'POST' }).catch(() => {});
  };
  signal?.addEventListener('abort', handleCancelOnServer, { once: true });

  try {
    let notifiedFallback = false;
    let consecutivePollErrors = 0;

    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await abortableDelay(1500, signal);

      let statusRes: Response;
      try {
        statusRes = await fetch(`/api/evaluate/status/${encodeURIComponent(jobId)}`, { signal });
        consecutivePollErrors = 0;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        consecutivePollErrors++;
        if (consecutivePollErrors >= 5) {
          throw new Error('Koneksi ke server terputus saat memantau hasil analisis.');
        }
        continue;
      }

      const data = (await statusRes.json().catch(() => ({}))) as {
        status?: string;
        statusText?: string;
        progress?: number;
        usedModel?: string;
        didFallback?: boolean;
        rawText?: string;
        error?: string;
      };

      if (!statusRes.ok) {
        throw new Error(data.error || `Gagal memantau status evaluasi (${statusRes.status}).`);
      }

      if (typeof data.progress === 'number') {
        onProgress(data.progress);
      }
      if (data.statusText) {
        onStatus(data.statusText);
      }

      if (data.status === 'analyzing') {
        onStageChange?.('analyzing');
      } else if (data.status === 'fallback') {
        onStageChange?.('fallback');
        if (!notifiedFallback && data.usedModel) {
          notifiedFallback = true;
          onFallback?.(data.usedModel);
        }
      } else if (data.status === 'done') {
        if (!data.rawText) {
          throw new Error('Gemini tidak mengembalikan teks evaluasi.');
        }
        return {
          rawText: data.rawText,
          usedModel: data.usedModel || initialModel,
          didFallback: Boolean(data.didFallback),
        };
      } else if (data.status === 'error') {
        throw new Error(data.error || 'Terjadi kesalahan saat mengevaluasi video.');
      }
    }
  } finally {
    signal?.removeEventListener('abort', handleCancelOnServer);
  }
}
