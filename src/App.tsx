import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, animate, motion, useReducedMotion } from 'motion/react';
import { createFilteredRecordingStream } from './lib/audioFilter';
import {
  clearCustomEndpointConfig,
  CUSTOM_ENDPOINT_PRESETS,
  DEFAULT_CUSTOM_ENDPOINT_CONFIG,
  loadCustomEndpointConfig,
  maskSecret,
  saveCustomEndpointConfig,
  testConnection,
  type CustomEndpointConfig,
  type CustomEndpointPreset,
} from './lib/customEndpoint';
import { CHANGELOG_DATA, CURRENT_APP_VERSION, LAST_SEEN_VERSION_KEY } from './lib/changelog';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import {
  addGlossaryTerms,
  clearLearningData,
  exportLearningSnapshot,
  getCorrectionCount,
  getPersistentGlossary,
  importLearningSnapshot,
  removeGlossaryTerm,
  saveAuditorCorrection,
  type LearningSnapshot,
} from './lib/learningStore';
import {
  decryptSyncPayload,
  deriveSyncCredentials,
  encryptSyncPayload,
  generateSyncCode,
  normalizeSyncCode,
} from './lib/syncCrypto';
import { toDataURL as qrToDataURL } from 'qrcode';
import { registerSW } from 'virtual:pwa-register';
import {
  ALL_MODEL_OPTIONS,
  buildBoundedGuidesText,
  cleanWhatsAppText,
  clearGuidesFromStorage,
  detectScriptMismatch,
  EvaluationRecord,
  formatDuration,
  formatFileSize,
  formatIndonesianPeriod,
  formatModelRouteBadge,
  formatWeekId,
  getCustomDeepgramKeys,
  getCustomGroqKeys,
  getCustomStoredApiKey,
  getGeminiKeyStatuses,
  getMondayOfCurrentWeek,
  getUseServerDefaultKey,
  getVideoDurationSeconds,
  GuideItem,
  isValidGeminiApiKey,
  loadGuidesFromStorage,
  parseDocxFile,
  parseEvaluationMarkdown,
  parseGeminiApiKeys,
  parseExcelFile,
  parseImageFile,
  parsePdfFile,
  recheckAudioSegment,
  resetGeminiKeyStatuses,
  resolveInitialModel,
  runVideoEvaluationQueue,
  safeGetItem,
  safeRemoveItem,
  safeSetItem,
  SAMPLE_RESULT,
  saveCustomDeepgramKey,
  saveCustomGroqKey,
  saveCustomStoredApiKey,
  saveGuidesToStorage,
  setUseServerDefaultKey,
  STORAGE_KEYS,
  type GeminiKeyStatusRecord,
  type GeminiModelOption,
  type ThinkingLevelOverride,
} from './lib/evaluator';

const MAX_QUEUE_VIDEOS = 5;

// Pilihan Model AI Penilai (urutan tampil): Auto, Helium, Hydrogen, 3.8 Flash, 3.6 Flash.
// Gemini 4 Hydrogen (Cepat) tidak lagi ditampilkan; pilihan lama dimigrasikan ke Hydrogen + Low.
const HELIUM_MODEL_OPTION: GeminiModelOption = {
  id: 'gemini-helium',
  label: 'Gemini Helium',
  shortLabel: 'Helium',
  badge: 'Rekomendasi',
  pros: 'Model utama yang teliti membaca ucapan, gerakan, dan kecocokan skrip dengan hasil yang stabil.',
  cons: 'Prosesnya bisa sedikit lebih lama dibanding pilihan model yang lebih ringkas.',
};
const AUTO_MODEL_SELECTOR_OPTION =
  ALL_MODEL_OPTIONS.find((m) => m.id === 'auto') || ALL_MODEL_OPTIONS[0];
const MODEL_SELECTOR_OPTIONS: GeminiModelOption[] = [
  AUTO_MODEL_SELECTOR_OPTION,
  HELIUM_MODEL_OPTION,
  ...ALL_MODEL_OPTIONS.filter(
    (m) => m.id !== 'auto' && m.id !== 'gemini-4-hydrogen-fast'
  ),
];
const DEFAULT_MODEL_ID = AUTO_MODEL_SELECTOR_OPTION.id;

// Mode Berpikir per model (localStorage `custom_thinking_level`).
const THINKING_LEVEL_STORAGE_KEY = 'custom_thinking_level';
type ThinkingLevelChoice = 'low' | 'medium' | 'high' | 'xhigh';
const THINKING_LEVEL_OPTIONS: { id: ThinkingLevelChoice; label: string }[] = [
  { id: 'low', label: 'Cepat (Low)' },
  { id: 'medium', label: 'Seimbang (Medium)' },
  { id: 'high', label: 'Teliti (High)' },
  { id: 'xhigh', label: 'Maksimal (XHigh)' },
];
const THINKING_LEVELS_BY_MODEL: Record<string, ThinkingLevelChoice[]> = {
  'gemini-helium': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
  'gemini-3.6-flash': [],
};
const DEFAULT_THINKING_LEVEL: ThinkingLevelChoice = 'high';
const isThinkingChoice = (value: string | null): value is ThinkingLevelChoice =>
  value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh';
const allowedThinkingLevels = (modelId: string): ThinkingLevelChoice[] =>
  THINKING_LEVELS_BY_MODEL[modelId] || [];
const clampThinkingLevel = (
  modelId: string,
  level: ThinkingLevelChoice
): ThinkingLevelChoice | undefined => {
  const allowed = allowedThinkingLevels(modelId);
  if (allowed.length === 0) return undefined;
  return allowed.includes(level) ? level : allowed[allowed.length - 1];
};

// Sinkron otomatis HP & Laptop: kode & waktu sinkron terakhir disimpan lokal.
const SYNC_CODE_STORAGE_KEY = 'bri_sync_code';
const SYNC_UPDATED_AT_STORAGE_KEY = 'bri_sync_updated_at';
const SYNC_DEBOUNCE_MS = 1500;
const SYNC_PAYLOAD_VERSION = 1;
const SYNC_PAIRING_TTL_MS = 300_000; // QR/link pairing berlaku 5 menit.
const SYNC_PENDING_SESSION_KEY = 'bri_sync_pending_code';
const PWA_AUTO_RELOAD_GUARD_KEY = 'bri_pwa_auto_reload_build_id';

interface SyncPayload {
  version: number;
  geminiApiKey: string;
  deepgramApiKey: string;
  groqApiKey: string;
  selectedModel: string;
  auditorNotes: string;
  history: EvaluationRecord[];
  learning: LearningSnapshot;
  updatedAt: number;
}

// Input kode dari pengguna dirapikan ke bentuk BRI-XXXX-XXXX-XXXX (12 huruf/angka).
const formatSyncCodeForDisplay = (raw: string): string => {
  const compact = normalizeSyncCode(raw).replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('BRI') ? compact.slice(3) : compact;
  if (body.length !== 12) return '';
  return `BRI-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
};

const maskSyncCode = (code: string): string => {
  const compact = normalizeSyncCode(code);
  return `BRI-••••-••••-${compact.slice(-4)}`;
};

const buildSyncLink = (code: string, expiresAt?: number): string => {
  const query = expiresAt ? `?sync=${code}&exp=${expiresAt}` : `?sync=${code}`;
  return typeof window === 'undefined' ? `/${query}` : `${window.location.origin}/${query}`;
};

// Pesan error sinkron dibuat sederhana (tanpa istilah teknis) untuk pengguna.
const syncErrorMessage = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : '';
  if (!raw || /failed to fetch|networkerror|load failed|network request/i.test(raw)) {
    return 'Tidak bisa menghubungi server sinkron. Periksa koneksi internet, lalu coba lagi.';
  }
  return raw;
};

// Label singkat 1-6 pipeline direct (Stage 7 re-verify dinonaktifkan).
const EVALUATION_STAGES = [
  'Checklist skrip',
  'Unggah video & audio',
  'Observasi visual',
  'Observasi gerakan',
  'Transkripsi audio',
  'Cross-check skrip',
] as const;

// Khusus visual_inspection: Stage 4/5/6 berwording visual (Stage 5 dilewati); Stage 1/2/3 sama persis.
const VISUAL_EVALUATION_STAGES = [
  EVALUATION_STAGES[0],
  EVALUATION_STAGES[1],
  EVALUATION_STAGES[2],
  'Observasi fisik visual',
  'Transkripsi audio dilewati',
  'Cross-check skrip visual',
] as const;

const parseClockToSec = (time: string): number | null => {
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
};

// Hasil re-check bisa satu paragraf ("Audio 100%: - [00:00] Satpam: ... [00:03] Nasabah: ..."), jadi pecah per penanda [MM:SS], bukan per baris.
const stripRecheckWrapper = (s: string) =>
  s
    .replace(/^\s*(?:(?:[-•*]\s*)|(?:Audio\s+100%\s*:\s*))*/i, '')
    .replace(/(?:\s*(?:[-•*]|Audio\s+100%\s*:))*\s*$/i, '')
    .trim();

const parseRecheckLines = (text: string) => {
  const body = String(text || '')
    .replace(/\n#{2,}\s*KESIMPULAN[\s\S]*$/i, '')
    .trim();
  const marks = [...body.matchAll(/\[(\d{1,3}:\d{2}(?::\d{2})?)\]/g)];
  return marks.flatMap((m, i) => {
    const seg = stripRecheckWrapper(body.slice((m.index ?? 0) + m[0].length, marks[i + 1]?.index));
    const colon = seg.indexOf(':');
    const hasRole = colon > 0 && colon <= 40;
    const role = (hasRole ? seg.slice(0, colon) : 'Audio 100%').replace(/[*`]/g, '').trim() || 'Audio 100%';
    const segText = stripRecheckWrapper((hasRole ? seg.slice(colon + 1) : seg).replace(/\s+/g, ' '))
      .replace(/^"|"$/g, '')
      .trim();
    return segText ? [{ time: m[1], role, text: segText }] : [];
  });
};

const cleanRecheckRaw = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => stripRecheckWrapper(l.trim()))
    .filter((l) => l && !/^##/.test(l) && !/^-?\s*(Status|Bukti):/i.test(l))
    .join('\n')
    .trim();

const AUDIT_MODE_LABELS: Record<string, string> = {
  roleplay: 'Roleplay Layanan',
  visual_inspection: 'Inspeksi Visual',
  hybrid: 'Gabungan',
};
const auditModeLabel = (mode?: string) => (mode ? AUDIT_MODE_LABELS[mode] : undefined);

const GUIDE_IMAGE_MAX_DIMENSION = 2048;
const GUIDE_IMAGE_COMPRESS_THRESHOLD_BYTES = 1_500_000;

// Foto checklist besar diperkecil (maks 2048px, JPEG) agar muat IndexedDB & payload; gagal -> file asli.
const compressGuideImageIfLarge = async (file: File): Promise<File> => {
  try {
    const bitmap = await createImageBitmap(file);
    const tooLarge =
      file.size > GUIDE_IMAGE_COMPRESS_THRESHOLD_BYTES ||
      Math.max(bitmap.width, bitmap.height) > GUIDE_IMAGE_MAX_DIMENSION;
    if (!tooLarge) {
      bitmap.close();
      return file;
    }
    const scale = Math.min(1, GUIDE_IMAGE_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return blob ? new File([blob], file.name, { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
};

// Count-up ~500ms untuk skor akurasi AI; langsung tampil bila reduced-motion.
const AnimatedAccuracyScore = ({ score }: { score: number }) => {
  const reduceMotion = useReducedMotion();
  const [displayScore, setDisplayScore] = useState(reduceMotion ? score : 0);
  useEffect(() => {
    if (reduceMotion) {
      setDisplayScore(score);
      return;
    }
    const controls = animate(0, score, {
      duration: 0.5,
      ease: 'easeOut',
      onUpdate: (v) => setDisplayScore(Math.round(v)),
    });
    return () => controls.stop();
  }, [score, reduceMotion]);
  return <>{displayScore}%</>;
};

type QueueItemStatus = 'waiting' | 'uploading' | 'analyzing' | 'fallback' | 'done' | 'error';

interface VideoQueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  durationSeconds: number | null;
  alreadyFiltered?: boolean;
  status: QueueItemStatus;
  statusDetail?: string;
  stage?: number;
  auditMode?: string;
  progress: number;
  result?: EvaluationRecord;
  error?: string;
  usedModelBadge?: string;
}

export default function App() {
  const currentMonday = useMemo(() => getMondayOfCurrentWeek(), []);
  const currentPeriodLabel = useMemo(() => formatIndonesianPeriod(currentMonday), [currentMonday]);

  const skipLaunchParam = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);

  const [isLaunching, setIsLaunching] = useState(() => !skipLaunchParam);
  const [launchFadeOut, setLaunchFadeOut] = useState(false);
  const [launchProgress, setLaunchProgress] = useState(() => (skipLaunchParam ? 100 : 0));

  const [activeBottomTab, setActiveBottomTab] = useState<'evaluasi' | 'settings'>('evaluasi');
  const [shortGuideOpen, setShortGuideOpen] = useState(false);
  const [confirmCacheResetOpen, setConfirmCacheResetOpen] = useState(false);
  const [cacheClearedMsg, setCacheClearedMsg] = useState('');
  const [phoneCopiedToast, setPhoneCopiedToast] = useState(false);
  const [whatsNewModalOpen, setWhatsNewModalOpen] = useState(false);

  const [selectedModel, setSelectedModel] = useState<string>(() => {
    const saved = safeGetItem(STORAGE_KEYS.MODEL_ID);
    // Migrasi pilihan lama "Gemini 4 Hydrogen (Cepat)" -> Hydrogen + mode Low.
    if (saved === 'gemini-4-hydrogen-fast') {
      safeSetItem(STORAGE_KEYS.MODEL_ID, 'gemini-4-hydrogen');
      safeSetItem(THINKING_LEVEL_STORAGE_KEY, 'low');
      return 'gemini-4-hydrogen';
    }
    return MODEL_SELECTOR_OPTIONS.some((m) => m.id === saved) ? (saved as string) : DEFAULT_MODEL_ID;
  });
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelChoice>(() => {
    const saved = safeGetItem(THINKING_LEVEL_STORAGE_KEY);
    return isThinkingChoice(saved) ? saved : DEFAULT_THINKING_LEVEL;
  });
  const activeModelInfo = useMemo(
    () => MODEL_SELECTOR_OPTIONS.find((m) => m.id === selectedModel) || MODEL_SELECTOR_OPTIONS[0],
    [selectedModel]
  );
  const allowedThinkingLevelsForModel = useMemo(
    () => allowedThinkingLevels(selectedModel),
    [selectedModel]
  );
  const effectiveThinkingLevel = useMemo(
    () => clampThinkingLevel(selectedModel, thinkingLevel),
    [selectedModel, thinkingLevel]
  );
  const thinkingLevelOverride = useMemo<ThinkingLevelOverride | undefined>(() => {
    if (!effectiveThinkingLevel) return undefined;
    return effectiveThinkingLevel === 'xhigh'
      ? 'XHIGH'
      : effectiveThinkingLevel === 'high'
        ? 'HIGH'
        : effectiveThinkingLevel === 'medium'
          ? 'MEDIUM'
          : 'LOW';
  }, [effectiveThinkingLevel]);
  const isThinkingLocked =
    selectedModel === 'auto' || selectedModel === 'gemini-3.6-flash';
  const supportsTabRecording = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    return !isMobileUA && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  }, []);

  const [guides, setGuides] = useState<GuideItem[]>([]);
  const [weeklyResetBanner, setWeeklyResetBanner] = useState(false);
  const [guideParsing, setGuideParsing] = useState(false);
  const [isGuideDragging, setIsGuideDragging] = useState(false);
  const [guideError, setGuideError] = useState('');

  // Per-user Gemini API Key state (stored locally in custom_gemini_api_key)
  const [customApiKey, setCustomApiKey] = useState<string>(() => getCustomStoredApiKey());
  const [useServerDefaultKey, setUseServerDefaultKeyState] = useState<boolean>(() =>
    getUseServerDefaultKey()
  );
  const [inlineApiKey, setInlineApiKey] = useState('');
  const [inlineApiKeyError, setInlineApiKeyError] = useState('');
  const [showInlineApiKey, setShowInlineApiKey] = useState(false);
  const [settingsApiInput, setSettingsApiInput] = useState<string>(() => getCustomStoredApiKey());
  const [showSettingsApiKey, setShowSettingsApiKey] = useState(false);
  // Deepgram API Key opsional (localStorage custom_deepgram_key); kosong = fallback Gemini.
  const [settingsDeepgramInput, setSettingsDeepgramInput] = useState<string>(() =>
    getCustomDeepgramKeys().join('\n')
  );
  const [showSettingsDeepgramKey, setShowSettingsDeepgramKey] = useState(false);
  const [deepgramKeyFeedback, setDeepgramKeyFeedback] = useState('');
  // Groq API Key opsional (localStorage custom_groq_key); kosong = fallback server/Deepgram/Gemini.
  const [settingsGroqInput, setSettingsGroqInput] = useState<string>(() => getCustomGroqKeys().join('\n'));
  const [showSettingsGroqKey, setShowSettingsGroqKey] = useState(false);
  const [groqKeyFeedback, setGroqKeyFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [apiKeyFeedback, setApiKeyFeedback] = useState('');
  const [confirmOverwriteApiKey, setConfirmOverwriteApiKey] = useState(false);
  const [confirmDeleteApiKey, setConfirmDeleteApiKey] = useState(false);
  // Pengaturan layanan AI tambahan (opsional, tersimpan di localStorage)
  const [customEndpointSaved, setCustomEndpointSaved] = useState<CustomEndpointConfig>(() =>
    loadCustomEndpointConfig()
  );
  const [customEndpointDraft, setCustomEndpointDraft] = useState<CustomEndpointConfig>(() =>
    loadCustomEndpointConfig()
  );
  const [showCustomEndpointKey, setShowCustomEndpointKey] = useState(false);
  const [customEndpointFeedback, setCustomEndpointFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [confirmOverwriteCustomEndpoint, setConfirmOverwriteCustomEndpoint] = useState(false);
  const [confirmDeleteCustomEndpoint, setConfirmDeleteCustomEndpoint] = useState(false);
  const [testingCustomEndpoint, setTestingCustomEndpoint] = useState(false);
  const customApiKeyCount = parseGeminiApiKeys(customApiKey).length;
  const groqApiKeyCount = parseGeminiApiKeys(settingsGroqInput).length;
  const deepgramApiKeyCount = parseGeminiApiKeys(settingsDeepgramInput).length;
  const [keyStatuses, setKeyStatuses] = useState<GeminiKeyStatusRecord[]>(() =>
    getGeminiKeyStatuses(parseGeminiApiKeys(getCustomStoredApiKey()))
  );

  useEffect(() => {
    const sync = () => setKeyStatuses(getGeminiKeyStatuses(parseGeminiApiKeys(customApiKey)));
    sync();
    window.addEventListener('gemini-key-status-updated', sync);
    return () => window.removeEventListener('gemini-key-status-updated', sync);
  }, [customApiKey]);
  const [showAllChangelog, setShowAllChangelog] = useState(false);
  const [auditorNotes, setAuditorNotes] = useState<string>(() => safeGetItem('bri_auditor_notes') || '');
  const [auditorNotesOpen, setAuditorNotesOpen] = useState<boolean>(() =>
    Boolean(safeGetItem('bri_auditor_notes')?.trim())
  );
  const [extGuideOpen, setExtGuideOpen] = useState(false);
  const EXT_LATEST_VERSION = '1.0.1';
  const [briExtVersion, setBriExtVersion] = useState<string>(() => {
    if (typeof document === 'undefined') return '';
    return document.documentElement.dataset.briExtVersion || '';
  });

  useEffect(() => {
    const existing = document.documentElement.dataset.briExtVersion;
    if (existing) setBriExtVersion(existing);
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'BRI_EXT_VERSION' && typeof event.data.version === 'string') {
        setBriExtVersion(event.data.version);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const isOlderExtVersion = (installed: string, latest: string): boolean => {
    const a = installed.split('.').map((n) => Number.parseInt(n, 10) || 0);
    const b = latest.split('.').map((n) => Number.parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const av = a[i] ?? 0;
      const bv = b[i] ?? 0;
      if (av !== bv) return av < bv;
    }
    return false;
  };
  const extNeedsUpdate = Boolean(briExtVersion) && isOlderExtVersion(briExtVersion, EXT_LATEST_VERSION);

  const [videoQueue, setVideoQueue] = useState<VideoQueueItem[]>([]);
  const [queueWarning, setQueueWarning] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const isolateVoice = true; // always filter background noise
  const [isEvaluating, setIsEvaluating] = useState(false);

  // Silent PWA update: when a new SW is waiting, apply it automatically only
  // while no evaluation/upload is active; otherwise defer until idle.
  const [pwaUpdateReady, setPwaUpdateReady] = useState(false);
  const updateServiceWorkerRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    const updateServiceWorker = registerSW({
      immediate: true,
      onNeedRefresh() {
        setPwaUpdateReady(true);
      },
      onRegisterError(error) {
        console.error('PWA registration error:', error);
      },
    });
    updateServiceWorkerRef.current = updateServiceWorker;
    return () => {
      updateServiceWorkerRef.current = null;
    };
  }, []);

  const [evalError, setEvalError] = useState('');
  const [mismatchReason, setMismatchReason] = useState<string | null>(null);

  // Tab / Screen Recorder state (getDisplayMedia + MediaRecorder)
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingAudioWarning, setRecordingAudioWarning] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const cancelRecordingRef = useRef(false);
  const filterCleanupRef = useRef<(() => void) | null>(null);
  const tabRecordCounterRef = useRef(0);
  const evalAbortControllerRef = useRef<AbortController | null>(null);

  // Auto-update watcher: defer while any upload/evaluation/recording is active.
  const pwaUpdateBusy = isEvaluating || isRecording || videoQueue.length > 0;
  const pwaUpdateBusyRef = useRef(pwaUpdateBusy);
  pwaUpdateBusyRef.current = pwaUpdateBusy;
  const pwaUpdateInFlightRef = useRef(false);
  const pwaReloadGuardFallbackRef = useRef('');

  useEffect(() => {
    if (!pwaUpdateReady || pwaUpdateBusy) return;
    if (pwaUpdateInFlightRef.current) return;
    pwaUpdateInFlightRef.current = true;

    const requestWaitingWorkerInfo = async (): Promise<{ hasWaiting: boolean; buildId: string }> => {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
        return { hasWaiting: false, buildId: '' };
      }
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        const waiting = registration?.waiting;
        if (!waiting) return { hasWaiting: false, buildId: '' };
        const buildId = await new Promise<string>((resolve) => {
          const channel = new MessageChannel();
          const timer = window.setTimeout(() => resolve(''), 1000);
          channel.port1.onmessage = (event: MessageEvent) => {
            window.clearTimeout(timer);
            const value = (event.data as { buildId?: unknown } | null)?.buildId;
            resolve(typeof value === 'string' ? value : '');
          };
          waiting.postMessage({ type: 'GET_BUILD_ID' }, [channel.port2]);
        });
        return { hasWaiting: true, buildId };
      } catch {
        return { hasWaiting: false, buildId: '' };
      }
    };

    const runAutoUpdate = async () => {
      const { hasWaiting, buildId } = await requestWaitingWorkerInfo();
      // If the user started an evaluation/upload while we were checking, defer.
      if (!hasWaiting || pwaUpdateBusyRef.current) {
        pwaUpdateInFlightRef.current = false;
        return;
      }

      const guardKey = buildId || `version:${CURRENT_APP_VERSION}`;
      let previousGuard = '';
      try {
        previousGuard = sessionStorage.getItem(PWA_AUTO_RELOAD_GUARD_KEY) || '';
      } catch {
        previousGuard = pwaReloadGuardFallbackRef.current;
      }
      if (previousGuard === guardKey) {
        pwaUpdateInFlightRef.current = false;
        return;
      }
      try {
        sessionStorage.setItem(PWA_AUTO_RELOAD_GUARD_KEY, guardKey);
      } catch {
        pwaReloadGuardFallbackRef.current = guardKey;
      }

      // Preserve pending sync code from the URL across the silent reload.
      try {
        const rawSearch = window.location.search || '';
        const rawHash = window.location.hash || '';
        const queryParams = new URLSearchParams(rawSearch);
        const hashParams = new URLSearchParams(rawHash.replace(/^#/, ''));
        const incoming = formatSyncCodeForDisplay(
          queryParams.get('sync') || hashParams.get('sync') || ''
        );
        if (incoming) sessionStorage.setItem(SYNC_PENDING_SESSION_KEY, incoming);
      } catch {
        // Link sinkron tidak terbaca: lanjutkan pembaruan seperti biasa.
      }

      try {
        await updateServiceWorkerRef.current?.(true);
      } catch (error) {
        console.error('PWA auto-update failed:', error);
      }

      // Fallback reload if Workbox controlling event doesn't fire promptly.
      window.setTimeout(() => {
        window.location.reload();
      }, 1500);
    };

    void runAutoUpdate();
  }, [pwaUpdateReady, pwaUpdateBusy]);

  // Result view states
  const [activeVideoTabIndex, setActiveVideoTabIndex] = useState(0);
  const [standaloneResult, setStandaloneResult] = useState<EvaluationRecord | null>(null);
  const [mainTab, setMainTab] = useState<'input' | 'result'>('input');
  const [resultTab, setResultTab] = useState<'summary' | 'transcript' | 'full'>('summary');
  const [recheckHint, setRecheckHint] = useState('');
  const [recheckBusyKey, setRecheckBusyKey] = useState('');
  const [recheckResult, setRecheckResult] = useState<{ key: string; text: string } | null>(null);
  const [recheckError, setRecheckError] = useState('');
  const [recheckAppliedMsg, setRecheckAppliedMsg] = useState('');
  // Koreksi auditor per item scriptChecklist (key `${recordId}:${idx}`).
  const [correctionOpenKey, setCorrectionOpenKey] = useState<string | null>(null);
  const [correctionVerdict, setCorrectionVerdict] = useState(true);
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionTerms, setCorrectionTerms] = useState('');
  const [correctionSavedKeys, setCorrectionSavedKeys] = useState<string[]>([]);
  // Memori Belajar & Glosarium (Settings).
  const [correctionCount, setCorrectionCount] = useState(0);
  const [glossaryTerms, setGlossaryTerms] = useState<string[]>([]);
  const [newGlossaryTerm, setNewGlossaryTerm] = useState('');
  const [confirmResetMemory, setConfirmResetMemory] = useState(false);
  const [memoryFeedback, setMemoryFeedback] = useState('');
  // Sinkron Otomatis HP & Laptop (Pengaturan).
  const [syncCode, setSyncCode] = useState<string>(() =>
    formatSyncCodeForDisplay(safeGetItem(SYNC_CODE_STORAGE_KEY) || '')
  );
  const [localSyncUpdatedAt, setLocalSyncUpdatedAt] = useState<number>(() => {
    const raw = Number(safeGetItem(SYNC_UPDATED_AT_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  });
  const [syncInput, setSyncInput] = useState('');
  const [showSyncCode, setShowSyncCode] = useState(false);
  const [syncQrDataUrl, setSyncQrDataUrl] = useState('');
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [syncMessage, setSyncMessage] = useState('');
  const [syncBanner, setSyncBanner] = useState<{
    status: 'syncing' | 'success' | 'error';
    message: string;
  } | null>(null);
  const syncBannerTimerRef = useRef<number | null>(null);
  const [syncCopiedMsg, setSyncCopiedMsg] = useState('');
  const [syncPairingModalOpen, setSyncPairingModalOpen] = useState(false);
  const [syncPairingOpenedAt, setSyncPairingOpenedAt] = useState(0);
  const [syncPairingExpiresAt, setSyncPairingExpiresAt] = useState(0);
  const [syncPairingNow, setSyncPairingNow] = useState(() => Date.now());
  const [syncPairingClaimDetected, setSyncPairingClaimDetected] = useState(false);
  const syncPairingClaimDetectedRef = useRef(false);
  const syncReadyRef = useRef(false);
  const syncSuppressPushRef = useRef(false);
  const syncDebounceRef = useRef<number | null>(null);
  const syncFirstRenderRef = useRef(true);

  const clearSyncBannerTimer = () => {
    if (syncBannerTimerRef.current !== null) {
      window.clearTimeout(syncBannerTimerRef.current);
      syncBannerTimerRef.current = null;
    }
  };

  const showSyncBanner = (
    status: 'syncing' | 'success' | 'error',
    message: string,
    autoDismissMs?: number
  ) => {
    clearSyncBannerTimer();
    setSyncBanner({ status, message });
    if (autoDismissMs && autoDismissMs > 0) {
      syncBannerTimerRef.current = window.setTimeout(() => {
        syncBannerTimerRef.current = null;
        setSyncBanner((current) => (current && current.status === status ? null : current));
      }, autoDismissMs);
    }
  };

  const dismissSyncBanner = () => {
    clearSyncBannerTimer();
    setSyncBanner(null);
  };

  const stashPendingSyncCode = (code: string) => {
    try {
      if (code) sessionStorage.setItem(SYNC_PENDING_SESSION_KEY, code);
    } catch {
      // sessionStorage tidak tersedia: abaikan.
    }
  };

  const readPendingSyncCode = (): string => {
    try {
      return formatSyncCodeForDisplay(sessionStorage.getItem(SYNC_PENDING_SESSION_KEY) || '');
    } catch {
      return '';
    }
  };

  const clearPendingSyncCode = () => {
    try {
      sessionStorage.removeItem(SYNC_PENDING_SESSION_KEY);
    } catch {
      // sessionStorage tidak tersedia: abaikan.
    }
  };

  useEffect(() => {
    return () => clearSyncBannerTimer();
  }, []);
  const syncPairingSecondsLeft =
    syncPairingModalOpen && syncPairingExpiresAt > 0
      ? Math.max(0, Math.ceil((syncPairingExpiresAt - syncPairingNow) / 1000))
      : 0;
  const syncPairingExpired = syncPairingModalOpen && syncPairingExpiresAt > 0 && syncPairingSecondsLeft <= 0;
  const syncPairingCountdown = `${String(Math.floor(syncPairingSecondsLeft / 60)).padStart(2, '0')}:${String(
    syncPairingSecondsLeft % 60
  ).padStart(2, '0')}`;
  const [reselectedVideoFile, setReselectedVideoFile] = useState<File | null>(null);
  const recheckVideoInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedToast, setCopiedToast] = useState(false);
  const [copiedAllToast, setCopiedAllToast] = useState(false);
  const [guideModalOpen, setGuideModalOpen] = useState<boolean>(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const [history, setHistory] = useState<EvaluationRecord[]>(() => {
    try {
      const raw = safeGetItem(STORAGE_KEYS.HISTORY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed
            .filter(
              (item): item is EvaluationRecord =>
                Boolean(item) && typeof item === 'object' && typeof (item as EvaluationRecord).id === 'string'
            )
            .map((item) => ({
              ...item,
              participantName: typeof item.participantName === 'string' ? item.participantName : 'Peserta',
              videoName: typeof item.videoName === 'string' ? item.videoName : 'Video',
              createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
              whatsappLines: Array.isArray(item.whatsappLines) ? item.whatsappLines.map(String) : [],
            }));
        }
      }
      return [];
    } catch {
      return [];
    }
  });

  const guideInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  // Check one-time "What's New" modal per version
  useEffect(() => {
    if (skipLaunchParam) return;
    const lastSeen = safeGetItem(LAST_SEEN_VERSION_KEY);
    if (lastSeen !== CURRENT_APP_VERSION) {
      setWhatsNewModalOpen(true);
    }
  }, [skipLaunchParam]);

  // Opening launch animation with progress bar (~2.6s total)
  useEffect(() => {
    if (skipLaunchParam) {
      setIsLaunching(false);
      return;
    }
    const start = performance.now();
    const duration = 2600;
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const ratio = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - ratio, 3);
      setLaunchProgress(Math.round(eased * 100));

      if (ratio < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setLaunchFadeOut(true);
        setTimeout(() => setIsLaunching(false), 400);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [skipLaunchParam]);

  // Weekly cycle auto-reset every Monday (00:00 local time) using IndexedDB + localStorage
  useEffect(() => {
    let active = true;
    const checkWeeklyCycle = async () => {
      if (isEvaluating) return;
      const nowWeekId = formatWeekId(getMondayOfCurrentWeek());
      const stored = await loadGuidesFromStorage();
      if (!active || isEvaluating) return;

      if (stored && stored.weekId && stored.weekId !== nowWeekId) {
        await clearGuidesFromStorage(nowWeekId);
        if (!active) return;
        setGuides([]);
        setWeeklyResetBanner(true);
      } else if (stored && stored.guides.length > 0) {
        setGuides(stored.guides);
      } else if (stored && stored.weekId === nowWeekId) {
        setGuides(stored.guides);
      } else {
        await saveGuidesToStorage({ weekId: nowWeekId, guides: [] });
      }
    };

    void checkWeeklyCycle();
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkWeeklyCycle();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
    // isEvaluating dep: focus/visibility checks stay live and skip while evaluating.
  }, [isEvaluating]);

  // Guard accidental reload/close while an evaluation is in progress.
  useEffect(() => {
    if (!isEvaluating) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isEvaluating]);

  // Close modals on Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (historyDrawerOpen) setHistoryDrawerOpen(false);
        if (guideModalOpen) setGuideModalOpen(false);
        if (confirmCacheResetOpen) setConfirmCacheResetOpen(false);
        if (confirmResetMemory) setConfirmResetMemory(false);
        if (whatsNewModalOpen) handleDismissWhatsNew();
        if (mismatchReason) setMismatchReason(null);
        if (syncPairingModalOpen) {
          setSyncPairingModalOpen(false);
          setSyncPairingClaimDetected(false);
          syncPairingClaimDetectedRef.current = false;
          setSyncQrDataUrl('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyDrawerOpen, guideModalOpen, confirmCacheResetOpen, confirmResetMemory, whatsNewModalOpen, mismatchReason, syncPairingModalOpen]);

  // Lock background page scroll while What's New modal is open
  useEffect(() => {
    if (!whatsNewModalOpen) return;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;

    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [whatsNewModalOpen]);

  // Cleanup recording & evaluation resources on unmount
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
      if (filterCleanupRef.current) filterCleanupRef.current();
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      evalAbortControllerRef.current?.abort();
    };
  }, []);

  const persistGuides = (nextGuides: GuideItem[]) => {
    setGuides(nextGuides);
    const weekId = formatWeekId(getMondayOfCurrentWeek());
    void saveGuidesToStorage({ weekId, guides: nextGuides });
  };

  const persistHistory = (nextHistory: EvaluationRecord[]) => {
    setHistory(nextHistory);
    safeSetItem(STORAGE_KEYS.HISTORY, JSON.stringify(nextHistory));
  };

  const persistCustomApiKey = (nextKey: string) => {
    const normalized = parseGeminiApiKeys(nextKey).join('\n');
    saveCustomStoredApiKey(normalized);
    setCustomApiKey(normalized);
    setSettingsApiInput(normalized);
    if (normalized) {
      setUseServerDefaultKeyState(false);
    }
  };

  const handleSaveInlineApiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const keys = parseGeminiApiKeys(inlineApiKey);
    if (keys.length === 0) return;
    if (keys.some((k) => !isValidGeminiApiKey(k))) {
      setInlineApiKeyError(
        'Kuncinya belum benar. Salin ulang kunci dari Google — kunci yang benar diawali AQ. atau AIza — lalu tempelkan lagi di sini.'
      );
      return;
    }
    setInlineApiKeyError('');
    persistCustomApiKey(keys.join('\n'));
    setInlineApiKey('');
    setShowInlineApiKey(false);
  };

  const handleUseServerDefaultKey = () => {
    setUseServerDefaultKey(true);
    setUseServerDefaultKeyState(true);
  };

  const doSaveSettingsApiKey = (normalized: string) => {
    persistCustomApiKey(normalized);
    setConfirmOverwriteApiKey(false);
    const count = parseGeminiApiKeys(normalized).length;
    setApiKeyFeedback(
      count > 0
        ? `Berhasil disimpan di perangkat ini (${count} kunci). Jika kunci pertama kuotanya habis, aplikasi otomatis pindah ke kunci berikutnya.`
        : 'Kunci pribadi dikosongkan.'
    );
    setTimeout(() => setApiKeyFeedback(''), 3500);
  };

  const handleSaveSettingsApiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const keys = parseGeminiApiKeys(settingsApiInput);
    if (keys.some((k) => !isValidGeminiApiKey(k))) {
      setApiKeyFeedback(
        'Error: Kuncinya belum benar. Kunci Google yang benar diawali AQ. atau AIza. Silakan salin ulang dari website Google AI Studio.'
      );
      setTimeout(() => setApiKeyFeedback(''), 4000);
      return;
    }
    const normalized = keys.join('\n');
    // Timpa daftar key lama wajib konfirmasi dulu; simpan tanpa perubahan langsung tersimpan.
    if (normalized && customApiKey && normalized !== customApiKey) {
      setConfirmOverwriteApiKey(true);
      return;
    }
    doSaveSettingsApiKey(normalized);
  };

  const handleSaveSettingsDeepgramKey = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = parseGeminiApiKeys(settingsDeepgramInput).join('\n');
    saveCustomDeepgramKey(normalized);
    setSettingsDeepgramInput(normalized);
    const count = parseGeminiApiKeys(normalized).length;
    setDeepgramKeyFeedback(
      count > 0
        ? `Berhasil disimpan di perangkat ini (${count} kunci). Suara untuk tombol Cek Audio akan dibantu Deepgram; bila kunci ditolak atau kuotanya habis, aplikasi otomatis pindah ke kunci berikutnya.`
        : 'Kunci Deepgram dikosongkan. Suara kini diperiksa dengan bantuan bawaan Google seperti sebelumnya.'
    );
    setTimeout(() => setDeepgramKeyFeedback(''), 3500);
  };

  const handleSaveSettingsGroqKey = (e: React.FormEvent) => {
    e.preventDefault();
    const keys = parseGeminiApiKeys(settingsGroqInput);
    if (keys.some((k) => !k.startsWith('gsk_'))) {
      setGroqKeyFeedback({
        type: 'error',
        text: 'Kuncinya belum benar. Kunci Groq selalu diawali tulisan "gsk_". Silakan salin ulang dari website Groq.',
      });
      return;
    }
    const normalized = keys.join('\n');
    saveCustomGroqKey(normalized);
    setSettingsGroqInput(normalized);
    setGroqKeyFeedback({
      type: 'success',
      text:
        keys.length > 0
          ? `Berhasil disimpan di perangkat ini (${keys.length} kunci). Suara untuk tombol Cek Audio akan diubah jadi tulisan dengan bantuan Groq; bila kunci ditolak atau kuotanya habis, aplikasi otomatis pindah ke kunci berikutnya.`
          : 'Kunci Groq dikosongkan. Aplikasi tetap berjalan dengan bantuan bawaan seperti sebelumnya.',
    });
    setTimeout(() => setGroqKeyFeedback(null), 3500);
  };

  const handleResetSettingsApiKey = () => {
    persistCustomApiKey('');
    setConfirmDeleteApiKey(false);
    setConfirmOverwriteApiKey(false);
    setUseServerDefaultKey(false);
    setUseServerDefaultKeyState(false);
    setApiKeyFeedback('Kunci pribadi sudah dihapus. Silakan masukkan kunci baru bila perlu.');
    setTimeout(() => setApiKeyFeedback(''), 3500);
  };

  const handleConfirmClearLocalCache = async () => {
    const nowWeekId = formatWeekId(getMondayOfCurrentWeek());
    await clearGuidesFromStorage(nowWeekId);
    safeRemoveItem(STORAGE_KEYS.HISTORY);
    setGuides([]);
    setHistory([]);
    if (!isEvaluating) {
      setVideoQueue([]);
      setStandaloneResult(null);
      setActiveVideoTabIndex(0);
    }
    setConfirmCacheResetOpen(false);
    setCacheClearedMsg('Panduan dan riwayat yang tersimpan di perangkat ini sudah dibersihkan.');
    setTimeout(() => setCacheClearedMsg(''), 3000);
  };

  const handleCopySupportPhone = async () => {
    await copyTextToClipboard('0895329689737');
    setPhoneCopiedToast(true);
    setTimeout(() => setPhoneCopiedToast(false), 2200);
  };

  const handleDismissWhatsNew = () => {
    safeSetItem(LAST_SEEN_VERSION_KEY, CURRENT_APP_VERSION);
    setWhatsNewModalOpen(false);
  };

  const processGuideFiles = async (files: File[]) => {
    if (!files.length) return;
    setGuideError('');
    setGuideParsing(true);
    setWeeklyResetBanner(false);
    try {
      const existingNames = new Set(guides.map((g) => g.name.trim().toLowerCase()));
      const duplicateNames: string[] = [];
      const parsedItems: GuideItem[] = [];

      for (const f of files) {
        const normalizedName = f.name.trim().toLowerCase();
        if (existingNames.has(normalizedName)) {
          duplicateNames.push(f.name);
          continue;
        }
        existingNames.add(normalizedName);

        if (normalizedName.endsWith('.xlsx') || normalizedName.endsWith('.xls')) {
          parsedItems.push(await parseExcelFile(f));
        } else if (normalizedName.endsWith('.pdf')) {
          parsedItems.push(await parsePdfFile(f));
        } else if (normalizedName.endsWith('.docx')) {
          parsedItems.push(await parseDocxFile(f));
        } else if (
          normalizedName.endsWith('.jpg') ||
          normalizedName.endsWith('.jpeg') ||
          normalizedName.endsWith('.png') ||
          normalizedName.endsWith('.webp')
        ) {
          parsedItems.push(await parseImageFile(await compressGuideImageIfLarge(f)));
        } else {
          throw new Error(
            `Format tidak didukung: ${f.name} (gunakan .xlsx, .xls, .pdf, .docx, .jpg, .jpeg, .png, atau .webp)`
          );
        }
      }

      if (parsedItems.length > 0) {
        persistGuides([...guides, ...parsedItems]);
      }
      if (duplicateNames.length > 0) {
        setGuideError(`File sudah ada dan ditolak (duplikat): ${duplicateNames.join(', ')}`);
      }
    } catch (err) {
      setGuideError(err instanceof Error ? err.message : 'Gagal membaca file panduan.');
    } finally {
      setGuideParsing(false);
      if (guideInputRef.current) guideInputRef.current.value = '';
    }
  };

  const handleGuideFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    await processGuideFiles(files);
  };

  const addVideosToQueue = (files: File[], options?: { alreadyFiltered?: boolean }) => {
    if (!files.length) return;
    setEvalError('');
    setQueueWarning('');
    setStandaloneResult(null);

    const remainingSlots = MAX_QUEUE_VIDEOS - videoQueue.length;
    if (remainingSlots <= 0) {
      setQueueWarning('Maksimal 5 video dalam satu antrean agar proses tetap ringan dan stabil.');
      return;
    }

    let accepted = files;
    if (files.length > remainingSlots) {
      accepted = files.slice(0, remainingSlots);
      setQueueWarning('Maksimal 5 video dalam satu antrean agar proses tetap ringan dan stabil.');
    }

    const newItems: VideoQueueItem[] = accepted.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      name: file.name,
      size: file.size,
      durationSeconds: null,
      alreadyFiltered: options?.alreadyFiltered,
      status: 'waiting',
      progress: 0,
    }));

    setVideoQueue((prev) => [...prev, ...newItems]);
    setActiveVideoTabIndex(videoQueue.length);

    // Baca durasi tiap video secara asinkron via <video> tersembunyi (loadedmetadata)
    newItems.forEach((item) => {
      const file = item?.file;
      if (!file) return;
      void getVideoDurationSeconds(file).then((dur) => {
        setVideoQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, durationSeconds: dur } : q))
        );
      });
    });

    if (videoInputRef.current) videoInputRef.current.value = '';
  };

  const handleRemoveQueueItem = (id: string) => {
    if (isEvaluating) return;
    setQueueWarning('');
    setVideoQueue((prev) => {
      const next = prev.filter((q) => q.id !== id);
      if (activeVideoTabIndex >= next.length) {
        setActiveVideoTabIndex(Math.max(0, next.length - 1));
      }
      return next;
    });
  };

  const handleResetNextVideo = () => {
    if (isEvaluating) return;
    setVideoQueue([]);
    setQueueWarning('');
    setStandaloneResult(null);
    setEvalError('');
    setActiveVideoTabIndex(0);
    setMainTab('input');
    setResultTab('summary');
    tabRecordCounterRef.current = 0;
    if (videoInputRef.current) videoInputRef.current.value = '';
  };

  const updateQueueItem = (id: string, patch: Partial<VideoQueueItem>) => {
    setVideoQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleStartQueueEvaluation = async () => {
    if (guides.length === 0) {
      setEvalError('Unggah minimal satu file panduan minggu ini (.xlsx / .pdf / .docx / foto .jpg/.png/.webp).');
      return;
    }
    if (videoQueue.length === 0) {
      setEvalError('Tambahkan minimal 1 video roleplay (upload atau rekam tab) terlebih dahulu.');
      return;
    }

    evalAbortControllerRef.current?.abort();
    const controller = new AbortController();
    evalAbortControllerRef.current = controller;

    setStandaloneResult(null);
    setIsEvaluating(true);
    setEvalError('');
    setQueueWarning('');
    setResultTab('summary');
    setActiveVideoTabIndex(0);
    setMainTab('result');

    const snapshot = [...videoQueue];
    const combinedGuidesText = buildBoundedGuidesText(guides);
    const localHistoryAdditions: EvaluationRecord[] = [];

    try {
      // Runner antrean dengan prefetch single-slot: video berikutnya mulai disaring
      // & diunggah saat video aktif masuk fase analisis, tanpa upload ganda.
      await runVideoEvaluationQueue<VideoQueueItem>({
        items: snapshot,
        selectedModel,
        thinkingLevel: thinkingLevelOverride,
        isolateVoice,
        combinedGuidesText,
        guides,
        auditorNotes,
        signal: controller.signal,
        interVideoDelayMs: 10_000,
        updateItem: updateQueueItem,
        onActiveIndexChange: (index) => setActiveVideoTabIndex(index),
        onItemDone: (idx, item, { rawText, usedModel, didFallback }) => {
          const modelBadge = formatModelRouteBadge(selectedModel, usedModel, didFallback);
          const mismatch = detectScriptMismatch(rawText);
          if (mismatch) {
            updateQueueItem(item.id, {
              status: 'error',
              statusDetail: 'Tidak sesuai skrip',
              error: mismatch,
              usedModelBadge: modelBadge,
            });
            if (snapshot.length === 1) {
              setMismatchReason(mismatch);
            }
            return;
          }

          const displayParticipant = `Video ${idx + 1} — ${item.name.replace(/\.[^.]+$/, '')}`;
          const record = parseEvaluationMarkdown(
            rawText,
            displayParticipant,
            item.name,
            guides,
            usedModel
          );
          updateQueueItem(item.id, {
            status: 'done',
            statusDetail: 'Selesai',
            result: record,
            usedModelBadge: modelBadge,
          });
          localHistoryAdditions.unshift(record);
        },
      });

      if (localHistoryAdditions.length > 0) {
        const nextHistory = [...localHistoryAdditions, ...history].slice(0, 10);
        persistHistory(nextHistory);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setEvalError('Analisis antrean dihentikan.');
      } else {
        setEvalError(err instanceof Error ? err.message : 'Terjadi kesalahan pada antrean evaluasi.');
      }
    } finally {
      if (evalAbortControllerRef.current === controller) {
        evalAbortControllerRef.current = null;
      }
      setIsEvaluating(false);
    }
  };

  const handleCancelEvaluation = () => {
    evalAbortControllerRef.current?.abort();
  };

  const stopRecordingTracks = () => {
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (filterCleanupRef.current) {
      filterCleanupRef.current();
      filterCleanupRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  };

  const handleStartTabRecording = async () => {
    if (isEvaluating || isRecording) return;
    setEvalError('');
    setQueueWarning('');
    setRecordingAudioWarning(false);

    if (videoQueue.length >= MAX_QUEUE_VIDEOS) {
      setQueueWarning('Maksimal 5 video dalam satu antrean agar proses tetap ringan dan stabil.');
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      setEvalError('Browser/perangkat ini tidak mendukung rekam layar tab (gunakan Chrome/Edge di laptop).');
      return;
    }

    try {
      const displayConstraints = {
        video: true,
        audio: true,
        preferCurrentTab: false,
      } as DisplayMediaStreamOptions;

      const stream = await navigator.mediaDevices.getDisplayMedia(displayConstraints);
      mediaStreamRef.current = stream;

      if (stream.getAudioTracks().length === 0) {
        setRecordingAudioWarning(true);
      }

      const filtered = isolateVoice
        ? createFilteredRecordingStream(stream)
        : { stream, cleanup: () => {} };
      filterCleanupRef.current = filtered.cleanup;

      const preferredMimeTypes = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
      const chosenMimeType = preferredMimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

      const recorder = new MediaRecorder(filtered.stream, {
        mimeType: chosenMimeType,
        videoBitsPerSecond: 1_000_000,
        audioBitsPerSecond: 128_000,
      });

      recordedChunksRef.current = [];
      cancelRecordingRef.current = false;
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stopRecordingTracks();
        setIsRecording(false);
        setRecordingAudioWarning(false);

        if (cancelRecordingRef.current) {
          recordedChunksRef.current = [];
          return;
        }

        const blob = new Blob(recordedChunksRef.current, { type: chosenMimeType });
        recordedChunksRef.current = [];
        if (blob.size === 0) {
          setEvalError('Rekaman kosong. Silakan coba rekam ulang.');
          return;
        }

        tabRecordCounterRef.current += 1;
        const fileName = `Rekaman-Tab-${tabRecordCounterRef.current}.webm`;
        const recordedFile = new File([blob], fileName, { type: chosenMimeType });
        addVideosToQueue([recordedFile], { alreadyFiltered: isolateVoice });
      };

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop();
          }
        };
      }

      setRecordingSeconds(0);
      setIsRecording(true);
      recorder.start(1000);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      stopRecordingTracks();
      setIsRecording(false);
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setEvalError('Izin berbagi layar/tab dibatalkan.');
      } else {
        setEvalError(err instanceof Error ? err.message : 'Gagal memulai perekaman layar/tab.');
      }
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      cancelRecordingRef.current = false;
      mediaRecorderRef.current.stop();
    }
  };

  const handleCancelRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      cancelRecordingRef.current = true;
      mediaRecorderRef.current.stop();
    } else {
      stopRecordingTracks();
      setIsRecording(false);
    }
  };

  const formatTimer = (totalSec: number) => {
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const copyTextToClipboard = async (textToCopy: string) => {
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(textToCopy);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        // ignore
      }
    }
  };

  const handleCopyWhatsApp = async (lines: string[]) => {
    await copyTextToClipboard(cleanWhatsAppText(lines));
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 2200);
  };

  const doneQueueItems = useMemo(
    () => videoQueue.filter((q) => q.status === 'done' && q.result),
    [videoQueue]
  );

  const handleCopyAllWhatsApp = async () => {
    if (doneQueueItems.length === 0) return;
    const combined = doneQueueItems
      .map((item) => cleanWhatsAppText(item.result!.whatsappLines))
      .join('\n\n────────────────────\n\n');
    await copyTextToClipboard(combined);
    setCopiedAllToast(true);
    setTimeout(() => setCopiedAllToast(false), 2400);
  };

  const activeQueueItem = videoQueue[activeVideoTabIndex] || null;
  const activeQueuePct =
    activeQueueItem && typeof activeQueueItem.progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(activeQueueItem.progress)))
      : 0;
  const activeQueueStageLabel = activeQueueItem
    ? EVALUATION_STAGES[(activeQueueItem.stage ?? 0) - 1] || 'Memproses...'
    : 'Memproses...';
  const displayedRecord = standaloneResult || activeQueueItem?.result || null;
  const displayedAuditModeLabel = auditModeLabel(displayedRecord?.auditMode);
  const isVisualInspection = displayedRecord?.auditMode === 'visual_inspection';
  const unverifiableNonVideoItems = (displayedRecord?.scriptChecklist || []).filter(
    (c) =>
      c?.evidenceType === 'NON_VIDEO' &&
      c.met === false &&
      (!c.evidence || c.evidence.includes('Tidak dapat diverifikasi dari video'))
  );
  const hasAnyResultOrQueue = Boolean(standaloneResult) || videoQueue.some((q) => q.status !== 'waiting' || q.result);

  const launchStatusText =
    launchProgress < 35
      ? 'Mempersiapkan modul evaluator...'
      : launchProgress < 75
        ? 'Memeriksa panduan & konfigurasi...'
        : 'Aplikasi siap digunakan!';

  const queueFull = videoQueue.length >= MAX_QUEUE_VIDEOS;

  // File sumber audio: file antrean aktif, atau file yang dipilih ulang untuk hasil Riwayat lama.
  const recheckSourceFile =
    (!standaloneResult && activeQueueItem && displayedRecord && activeQueueItem?.result?.id === displayedRecord.id
      ? activeQueueItem?.file
      : null) ||
    reselectedVideoFile;

  useEffect(() => {
    if (!displayedRecord) return;
    setRecheckResult(null);
    setRecheckError('');
    setRecheckAppliedMsg('');
    setRecheckHint('');
    setReselectedVideoFile(null);
    setCorrectionOpenKey(null);
    setCorrectionReason('');
    setCorrectionTerms('');
    // Reset hanya saat berpindah hasil evaluasi.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedRecord?.id]);

  const renderStageSteps = (stage?: number, auditMode?: string) => {
    if (!stage) return null;
    const stages = auditMode === 'visual_inspection' ? VISUAL_EVALUATION_STAGES : EVALUATION_STAGES;
    return (
      <ol aria-label="Progres 6 tahap evaluasi" className="flex flex-wrap gap-1 justify-center">
        {stages.map((label, i) => {
          const n = i + 1;
          const isDone = n < stage;
          const isActive = n === stage;
          return (
            <li
              key={label}
              aria-current={isActive ? 'step' : undefined}
              className={`px-2 py-1 rounded-full font-label text-[11px] inline-flex items-center gap-1 border ${
                isActive
                  ? 'bg-primary text-on-primary border-primary'
                  : isDone
                    ? 'bg-success-container text-on-success-container border-success/40'
                    : 'bg-surface-container-low text-on-surface-variant border-outline-variant'
              }`}
            >
              <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                {isDone ? 'check' : isActive ? 'progress_activity' : 'schedule'}
              </span>
              <span>
                {n}. {label}
              </span>
            </li>
          );
        })}
      </ol>
    );
  };

  const runAudioRecheck = async (key: string, start: number, end: number, reason: string) => {
    const file = recheckSourceFile;
    if (!file || !displayedRecord || !(end > start)) return;
    setRecheckBusyKey(key);
    setRecheckError('');
    setRecheckAppliedMsg('');
    try {
      const text = await recheckAudioSegment(
        file,
        { start, end, reason },
        buildBoundedGuidesText(guides),
        customApiKey,
        resolveInitialModel(selectedModel, activeQueueItem?.durationSeconds ?? end),
        recheckHint.trim()
      );
      setRecheckResult({ key, text });
    } catch (err) {
      setRecheckError(err instanceof Error ? err.message : 'Transkrip ulang audio gagal.');
    } finally {
      setRecheckBusyKey('');
    }
  };

  const handleFullAudioRecheck = async () => {
    let end = activeQueueItem?.durationSeconds ?? null;
    if (!end && recheckSourceFile) end = await getVideoDurationSeconds(recheckSourceFile);
    if (!end || end <= 0) {
      setRecheckError('Durasi video tidak terbaca, transkrip ulang penuh tidak bisa dimulai.');
      return;
    }
    await runAudioRecheck('full', 0, end, 'Transkrip ulang penuh 100% dari audio murni video ini.');
  };

  const handleRowAudioRecheck = async (idx: number) => {
    const rows = displayedRecord?.transcript || [];
    const start = parseClockToSec(rows[idx]?.time || '');
    if (start == null) {
      setRecheckError('Timestamp baris ini tidak terbaca, cek audio tidak bisa dimulai.');
      return;
    }
    const nextSec = rows
      .slice(idx + 1)
      .map((r) => parseClockToSec(r.time))
      .find((v): v is number => v != null && v > start);
    const knownDur = activeQueueItem?.durationSeconds;
    let end = nextSec ?? start + 10;
    if (knownDur && end > knownDur) end = knownDur;
    if (!(end > start)) end = start + 10;
    await runAudioRecheck(
      `row-${idx}`,
      start,
      end,
      `Cek ulang baris [${rows[idx].time}] ${rows[idx].role}: "${rows[idx].text}"`
    );
  };

  const applyRecheckResult = () => {
    if (!displayedRecord || !recheckResult) return;
    const rows = [...(displayedRecord.transcript || [])];
    const parsed = parseRecheckLines(recheckResult.text);
    const normText = (s: string) => s.trim().replace(/\s+/g, ' ');
    let next: typeof rows;
    if (recheckResult.key === 'full') {
      if (parsed.length) {
        next = parsed.map((p, i) => {
          const sec = parseClockToSec(p.time);
          const prev =
            rows.find((r) => r.time === p.time || (sec != null && parseClockToSec(r.time) === sec)) ||
            (parsed.length === rows.length ? rows[i] : undefined);
          return prev && normText(p.text) !== normText(prev.text)
            ? { ...p, revised: true, previousText: prev.text }
            : { ...p };
        });
      } else {
        const text = cleanRecheckRaw(recheckResult.text) || recheckResult.text.trim();
        const prev = rows[0];
        next = [
          {
            time: '00:00',
            role: 'Audio 100%',
            text,
            ...(prev && normText(text) !== normText(prev.text) ? { revised: true, previousText: prev.text } : {}),
          },
        ];
      }
    } else {
      const idx = Number(recheckResult.key.replace('row-', ''));
      if (!Number.isInteger(idx) || !rows[idx]) return;
      const prevRow = rows[idx];
      const replacement = parsed.length
        ? parsed.map((p) =>
            parsed.length === 1 && /^Audio\s+100%$/i.test(p.role) ? { ...p, role: prevRow.role } : p
          )
        : [
            {
              time: prevRow.time,
              role: prevRow.role,
              text: cleanRecheckRaw(recheckResult.text) || prevRow.text,
            },
          ];
      const changed = normText(replacement.map((r) => r.text).join(' ')) !== normText(prevRow.text);
      const flagged = changed
        ? replacement.map((r, i) => ({ ...r, revised: true, ...(i === 0 ? { previousText: prevRow.text } : {}) }))
        : replacement.map((r) => ({ time: r.time, role: r.role, text: r.text }));
      next = [...rows.slice(0, idx), ...flagged, ...rows.slice(idx + 1)];
    }
    const revisedTimes = next.filter((r) => r.revised).map((r) => `[${r.time}]`);
    const updated = { ...displayedRecord, transcript: next };
    if (standaloneResult) {
      setStandaloneResult(updated);
    } else if (activeQueueItem) {
      updateQueueItem(activeQueueItem.id, { result: updated });
    }
    if (history.some((h) => h.id === updated.id)) {
      persistHistory(history.map((h) => (h.id === updated.id ? updated : h)));
    }
    setRecheckResult(null);
    setRecheckAppliedMsg(
      revisedTimes.length
        ? `Transkrip diperbarui dari audio 100%. ${revisedTimes.length} bagian direvisi: ${revisedTimes.join(', ')}. Ringkasan WhatsApp tidak berubah.`
        : 'Transkrip diperbarui dari audio 100%. Tidak ada perubahan teks. Ringkasan WhatsApp tidak berubah.'
    );
  };

  const refreshLearningMemory = async () => {
    const [terms, count] = await Promise.all([getPersistentGlossary(), getCorrectionCount()]);
    setGlossaryTerms(terms);
    setCorrectionCount(count);
  };

  useEffect(() => {
    void refreshLearningMemory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ===== Sinkron Otomatis HP & Laptop =====
  const collectSyncPayload = async (): Promise<SyncPayload> => ({
    version: SYNC_PAYLOAD_VERSION,
    geminiApiKey: getCustomStoredApiKey(),
    deepgramApiKey: getCustomDeepgramKeys().join('\n'),
    groqApiKey: getCustomGroqKeys().join('\n'),
    selectedModel,
    auditorNotes,
    history,
    learning: await exportLearningSnapshot(),
    updatedAt: Date.now(),
  });

  const applySyncPayload = async (data: Partial<SyncPayload> | null) => {
    if (!data || typeof data !== 'object') return;
    // Cegah pantulan: perubahan dari data yang baru masuk tidak perlu dikirim balik.
    syncSuppressPushRef.current = true;
    try {
      if (typeof data.geminiApiKey === 'string') {
        const gemini = parseGeminiApiKeys(data.geminiApiKey).join('\n');
        persistCustomApiKey(gemini);
        setSettingsApiInput(gemini);
        if (gemini) setShowInlineApiKey(false);
      }
      if (typeof data.deepgramApiKey === 'string') {
        const deepgram = parseGeminiApiKeys(data.deepgramApiKey).join('\n');
        saveCustomDeepgramKey(deepgram);
        setSettingsDeepgramInput(deepgram);
      }
      if (typeof data.groqApiKey === 'string') {
        const groq = parseGeminiApiKeys(data.groqApiKey).join('\n');
        saveCustomGroqKey(groq);
        setSettingsGroqInput(groq);
      }
      if (typeof data.selectedModel === 'string' && MODEL_SELECTOR_OPTIONS.some((m) => m.id === data.selectedModel)) {
        setSelectedModel(data.selectedModel);
        safeSetItem(STORAGE_KEYS.MODEL_ID, data.selectedModel);
      }
      if (typeof data.auditorNotes === 'string') {
        setAuditorNotes(data.auditorNotes);
        safeSetItem('bri_auditor_notes', data.auditorNotes);
        setAuditorNotesOpen(Boolean(data.auditorNotes.trim()));
      }
      if (Array.isArray(data.history)) {
        const nextHistory = data.history
          .filter(
            (item): item is EvaluationRecord =>
              Boolean(item) && typeof item === 'object' && typeof (item as EvaluationRecord).id === 'string'
          )
          .slice(0, 10);
        persistHistory(nextHistory);
      }
      if (data.learning && typeof data.learning === 'object') {
        await importLearningSnapshot({
          corrections: Array.isArray(data.learning.corrections) ? data.learning.corrections : [],
          glossary: Array.isArray(data.learning.glossary) ? data.learning.glossary : [],
        });
        await refreshLearningMemory();
      }
    } finally {
      window.setTimeout(() => {
        syncSuppressPushRef.current = false;
      }, SYNC_DEBOUNCE_MS + 500);
    }
  };

  const readRemoteSyncMeta = async (code: string) => {
    const { syncId, cryptoKey } = await deriveSyncCredentials(code);
    const res = await fetch(`/api/sync?id=${syncId}`, { cache: 'no-store' });
    const body = (await res.json().catch(() => null)) as
      | { exists?: boolean; iv?: string; ciphertext?: string; updatedAt?: number; error?: string }
      | null;
    if (!res.ok) throw new Error(body?.error || 'Gagal membaca data sinkron.');
    if (!body?.exists || !body.iv || !body.ciphertext) {
      return { cryptoKey, exists: false as const, iv: '', ciphertext: '', updatedAt: 0 };
    }
    return {
      cryptoKey,
      exists: true as const,
      iv: body.iv,
      ciphertext: body.ciphertext,
      updatedAt: Number(body.updatedAt) || 0,
    };
  };

  const pullSyncFromCloud = async (
    code: string,
    options?: { force?: boolean; silent?: boolean; banner?: boolean }
  ) => {
    if (!code) return false;
    try {
      setSyncStatus('syncing');
      if (!options?.silent) setSyncMessage('Menghubungi perangkat lain...');
      const remote = await readRemoteSyncMeta(code);
      if (!remote.exists) {
        setSyncStatus('idle');
        if (!options?.silent) {
          setSyncMessage('Belum ada data di kode ini. Data dari perangkat ini akan dikirim lebih dulu.');
        }
        return false;
      }
      const localAt = Number(safeGetItem(SYNC_UPDATED_AT_STORAGE_KEY)) || 0;
      if (!options?.force && remote.updatedAt <= localAt) {
        setSyncStatus('synced');
        if (!options?.silent) setSyncMessage('Data di perangkat ini sudah paling baru.');
        if (options?.banner) {
          showSyncBanner('success', 'Sinkron berhasil. Data di perangkat ini sudah paling baru.', 5000);
        }
        return false;
      }
      let payload: SyncPayload;
      try {
        payload = await decryptSyncPayload<SyncPayload>(remote.cryptoKey, remote.iv, remote.ciphertext);
      } catch {
        throw new Error('Kode sinkron tidak cocok dengan data yang tersimpan. Periksa kembali kodenya.');
      }
      await applySyncPayload(payload);
      safeSetItem(SYNC_UPDATED_AT_STORAGE_KEY, String(remote.updatedAt));
      setLocalSyncUpdatedAt(remote.updatedAt);
      setSyncStatus('synced');
      setSyncMessage('Data terbaru dari perangkat lain sudah masuk ke HP/laptop ini.');
      if (options?.banner) {
        showSyncBanner(
          'success',
          'Sinkron berhasil. Kunci, catatan, riwayat, dan ingatan dari perangkat lain sudah masuk.',
          5000
        );
      }
      return true;
    } catch (err) {
      const message = syncErrorMessage(err);
      setSyncStatus('error');
      setSyncMessage(message);
      if (options?.banner) showSyncBanner('error', message);
      return false;
    }
  };

  const pushSyncToCloud = async (code: string, options?: { silent?: boolean; banner?: boolean }) => {
    if (!code) return false;
    try {
      setSyncStatus('syncing');
      if (!options?.silent) setSyncMessage('Mengirim data ke perangkat lain...');
      const { syncId, cryptoKey } = await deriveSyncCredentials(code);
      const payload = await collectSyncPayload();
      const { iv, ciphertext } = await encryptSyncPayload(cryptoKey, payload);
      const updatedAt = Date.now();
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: syncId, iv, ciphertext, updatedAt }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error || 'Gagal menyimpan data sinkron.');
      safeSetItem(SYNC_UPDATED_AT_STORAGE_KEY, String(updatedAt));
      setLocalSyncUpdatedAt(updatedAt);
      setSyncStatus('synced');
      if (!options?.silent) setSyncMessage('Data terbaru sudah dikirim. Perangkat lain menerimanya otomatis.');
      if (options?.banner) {
        showSyncBanner('success', 'Sinkron berhasil. Perangkat ini sudah terhubung dan siap dipakai.', 5000);
      }
      return true;
    } catch (err) {
      const message = syncErrorMessage(err);
      setSyncStatus('error');
      setSyncMessage(message);
      if (options?.banner) showSyncBanner('error', message);
      return false;
    }
  };

  // Beri tahu server bahwa perangkat ini baru saja memasangkan kode (best-effort).
  const signalSyncClaim = async (code: string) => {
    try {
      const { syncId } = await deriveSyncCredentials(code);
      await fetch(`/api/sync?id=${syncId}&claim=1`, { cache: 'no-store' });
    } catch {
      // Klaim bersifat best-effort: pairing tetap dilanjutkan.
    }
  };

  const openSyncPairingModal = () => {
    const now = Date.now();
    syncPairingClaimDetectedRef.current = false;
    setSyncPairingClaimDetected(false);
    setSyncPairingOpenedAt(now);
    setSyncPairingExpiresAt(now + SYNC_PAIRING_TTL_MS);
    setSyncPairingNow(now);
    setSyncQrDataUrl('');
    setShowSyncCode(false);
    setSyncCopiedMsg('');
    setSyncPairingModalOpen(true);
  };

  const closeSyncPairingModal = () => {
    syncPairingClaimDetectedRef.current = false;
    setSyncPairingClaimDetected(false);
    setSyncPairingModalOpen(false);
    setSyncQrDataUrl('');
  };

  const handleCreateSyncCode = async () => {
    const nextCode = generateSyncCode();
    safeSetItem(SYNC_CODE_STORAGE_KEY, nextCode);
    safeRemoveItem(SYNC_UPDATED_AT_STORAGE_KEY);
    setLocalSyncUpdatedAt(0);
    setSyncCode(nextCode);
    setSyncInput('');
    setSyncCopiedMsg('');
    syncReadyRef.current = true;
    openSyncPairingModal();
    await pushSyncToCloud(nextCode);
  };

  const handleConnectSyncCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = formatSyncCodeForDisplay(syncInput);
    if (!normalized) {
      setSyncStatus('error');
      setSyncMessage(
        'Kodenya belum lengkap. Kode sinkron terdiri dari 12 huruf/angka, contohnya BRI-ABCD-EFGH-JKLM.'
      );
      return;
    }
    safeSetItem(SYNC_CODE_STORAGE_KEY, normalized);
    setSyncCode(normalized);
    setSyncInput('');
    setShowSyncCode(true);
    setSyncCopiedMsg('');
    syncReadyRef.current = true;
    await signalSyncClaim(normalized);
    const pulled = await pullSyncFromCloud(normalized, { force: true });
    if (!pulled) {
      await pushSyncToCloud(normalized, { silent: true });
    }
  };

  const handleDisconnectSync = () => {
    safeRemoveItem(SYNC_CODE_STORAGE_KEY);
    safeRemoveItem(SYNC_UPDATED_AT_STORAGE_KEY);
    setSyncCode('');
    setLocalSyncUpdatedAt(0);
    closeSyncPairingModal();
    setShowSyncCode(false);
    setSyncInput('');
    setSyncCopiedMsg('');
    setSyncStatus('idle');
    setSyncMessage('Sinkron otomatis sudah dimatikan di perangkat ini. Data di perangkat tetap utuh.');
  };

  const handleSyncNow = async () => {
    if (!syncCode) return;
    const pulled = await pullSyncFromCloud(syncCode);
    const pushed = await pushSyncToCloud(syncCode);
    if (pulled && pushed) {
      setSyncMessage('Data dari perangkat lain sudah digabung, lalu data terbaru dikirim balik.');
    }
  };

  const handleCopySyncCode = async () => {
    if (!syncCode) return;
    await copyTextToClipboard(syncCode);
    setSyncCopiedMsg('Kode sinkron disalin. Tempelkan di perangkat lain.');
    setTimeout(() => setSyncCopiedMsg(''), 2400);
  };

  const handleCopySyncLink = async () => {
    if (!syncCode) return;
    await copyTextToClipboard(buildSyncLink(syncCode, syncPairingExpiresAt || undefined));
    setSyncCopiedMsg('Link sinkron disalin. Kirim ke HP, lalu buka linknya.');
    setTimeout(() => setSyncCopiedMsg(''), 2400);
  };

  // QR Code pairing (hanya saat pop-up terbuka dan belum kedaluwarsa).
  useEffect(() => {
    let cancelled = false;
    if (!syncPairingModalOpen || !syncCode || !syncPairingExpiresAt || Date.now() >= syncPairingExpiresAt) {
      setSyncQrDataUrl('');
      return;
    }
    void qrToDataURL(buildSyncLink(syncCode, syncPairingExpiresAt), { width: 240, margin: 1 })
      .then((url) => {
        if (!cancelled) setSyncQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setSyncQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [syncCode, syncPairingModalOpen, syncPairingExpiresAt]);

  // Hitung mundur pop-up pairing selagi terbuka.
  useEffect(() => {
    if (!syncPairingModalOpen) return;
    setSyncPairingNow(Date.now());
    const timer = window.setInterval(() => setSyncPairingNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [syncPairingModalOpen]);

  // Saat waktu habis, QR & link langsung disembunyikan/dikosongkan.
  useEffect(() => {
    if (syncPairingExpired) setSyncQrDataUrl('');
  }, [syncPairingExpired]);

  // Deteksi perangkat lain yang baru memasangkan kode ini, lalu tutup pop-up otomatis.
  useEffect(() => {
    if (!syncPairingModalOpen || !syncCode || !syncPairingOpenedAt) return;
    let cancelled = false;
    let closeTimer: number | null = null;
    const pollClaim = async () => {
      if (cancelled || syncPairingClaimDetectedRef.current) return;
      if (syncPairingExpiresAt && Date.now() >= syncPairingExpiresAt) return;
      try {
        const { syncId } = await deriveSyncCredentials(syncCode);
        const res = await fetch(`/api/sync?id=${syncId}&checkClaim=1`, { cache: 'no-store' });
        if (!res.ok || cancelled) return;
        const body = (await res.json().catch(() => null)) as { claimedAt?: number | null } | null;
        const claimedAt = typeof body?.claimedAt === 'number' ? body.claimedAt : null;
        if (claimedAt !== null && claimedAt >= syncPairingOpenedAt && !cancelled) {
          syncPairingClaimDetectedRef.current = true;
          setSyncPairingClaimDetected(true);
          closeTimer = window.setTimeout(() => {
            if (cancelled) return;
            syncPairingClaimDetectedRef.current = false;
            setSyncPairingClaimDetected(false);
            setSyncPairingModalOpen(false);
            setSyncQrDataUrl('');
          }, 1200);
        }
      } catch {
        // Polling best-effort: coba lagi pada interval berikutnya.
      }
    };
    void pollClaim();
    const interval = window.setInterval(() => {
      void pollClaim();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      if (closeTimer !== null) window.clearTimeout(closeTimer);
    };
  }, [syncPairingModalOpen, syncCode, syncPairingOpenedAt, syncPairingExpiresAt]);

  // Ambil kode pairing dari query (?sync=&exp=) maupun hash (#sync=&exp=), bersihkan URL,
  // lalu langsung klaim & tarik data. Mengembalikan true bila link pairing ditangani.
  const handleIncomingSyncLink = async (): Promise<boolean> => {
    let incoming = '';
    let hasSyncParam = false;
    let exp = NaN;
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    const searchHasSync = searchParams.has('sync');
    const hashHasSync = hashParams.has('sync');
    const hasRelevantParam =
      searchHasSync || hashHasSync || searchParams.has('exp') || hashParams.has('exp');
    if (!hasRelevantParam) return false;

    hasSyncParam = searchHasSync || hashHasSync;
    const rawSync = searchHasSync ? searchParams.get('sync') : hashHasSync ? hashParams.get('sync') : null;
    const rawExp = searchParams.get('exp') ?? hashParams.get('exp');
    incoming = formatSyncCodeForDisplay(rawSync || '');
    exp = rawExp ? Number(rawExp) : NaN;

    searchParams.delete('sync');
    searchParams.delete('exp');
    hashParams.delete('sync');
    hashParams.delete('exp');
    const restSearch = searchParams.toString();
    const restHash = hashParams.toString();
    try {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${restSearch ? `?${restSearch}` : ''}${restHash ? `#${restHash}` : ''}`
      );
    } catch {
      // Riwayat URL tidak bisa diubah: tetap lanjutkan pairing.
    }

    if (hasSyncParam && !incoming) {
      clearPendingSyncCode();
      const msg = 'Kode sinkron pada QR/link tidak valid. Minta QR atau link baru dari perangkat lain, lalu coba lagi.';
      setSyncStatus('error');
      setSyncMessage(msg);
      showSyncBanner('error', msg);
      return true;
    }
    if (!incoming) return false;
    if (Number.isFinite(exp) && exp > 0 && Date.now() > exp) {
      clearPendingSyncCode();
      const msg =
        'QR sudah kedaluwarsa setelah 5 menit. Minta buat QR baru di perangkat lain, lalu pindai lagi.';
      setSyncStatus('error');
      setSyncMessage(msg);
      showSyncBanner('error', msg);
      return true;
    }

    stashPendingSyncCode(incoming);
    safeSetItem(SYNC_CODE_STORAGE_KEY, incoming);
    setSyncCode(incoming);
    setShowSyncCode(true);
    setSyncStatus('syncing');
    setSyncMessage('Kode sinkron dari perangkat lain diterima. Mengambil data...');
    showSyncBanner('syncing', 'Menghubungkan perangkat... mengambil data sinkron.');
    await signalSyncClaim(incoming);
    const pulled = await pullSyncFromCloud(incoming, { force: true, banner: true });
    if (!pulled) await pushSyncToCloud(incoming, { silent: true, banner: true });
    clearPendingSyncCode();
    return true;
  };

  // Saat aplikasi dibuka atau dilanjutkan dari background: pairing lewat link/QR atau tarik data terbaru.
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const handledLink = await handleIncomingSyncLink();
      if (cancelled) {
        syncReadyRef.current = true;
        return;
      }
      if (handledLink) {
        syncReadyRef.current = true;
        return;
      }
      let code = syncCode;
      let fromStash = false;
      try {
        const stashed = readPendingSyncCode();
        if (stashed) {
          code = stashed;
          fromStash = true;
          safeSetItem(SYNC_CODE_STORAGE_KEY, stashed);
          setSyncCode(stashed);
          setShowSyncCode(true);
          setSyncStatus('syncing');
          setSyncMessage('Melanjutkan koneksi sinkron setelah pembaruan halaman...');
          showSyncBanner('syncing', 'Melanjutkan koneksi sinkron...');
        }
      } catch {
        // sessionStorage tidak terbaca: lanjut memakai kode yang sudah tersimpan.
      }
      if (cancelled) {
        syncReadyRef.current = true;
        return;
      }
      if (!code) {
        syncReadyRef.current = true;
        return;
      }
      if (fromStash) {
        await signalSyncClaim(code);
        const pulled = await pullSyncFromCloud(code, { force: true, banner: true });
        if (!pulled && !cancelled) await pushSyncToCloud(code, { silent: true, banner: true });
        if (!cancelled) clearPendingSyncCode();
      } else {
        await pullSyncFromCloud(code, { silent: true });
      }
      syncReadyRef.current = true;
    };
    void bootstrap();
    const onIncomingLink = () => {
      void handleIncomingSyncLink();
    };
    window.addEventListener('hashchange', onIncomingLink);
    window.addEventListener('popstate', onIncomingLink);
    window.addEventListener('median_app_resumed', onIncomingLink);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', onIncomingLink);
      window.removeEventListener('popstate', onIncomingLink);
      window.removeEventListener('median_app_resumed', onIncomingLink);
    };
    // Hanya berjalan sekali saat aplikasi pertama dibuka.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Kirim otomatis (jeda 1,5 detik) setiap kunci, catatan, riwayat, atau ingatan berubah.
  useEffect(() => {
    if (syncFirstRenderRef.current) {
      syncFirstRenderRef.current = false;
      return;
    }
    if (!syncCode || !syncReadyRef.current || syncSuppressPushRef.current) return;
    if (syncDebounceRef.current !== null) window.clearTimeout(syncDebounceRef.current);
    syncDebounceRef.current = window.setTimeout(() => {
      syncDebounceRef.current = null;
      if (!syncReadyRef.current || syncSuppressPushRef.current) return;
      void pushSyncToCloud(syncCode, { silent: true });
    }, SYNC_DEBOUNCE_MS);
    return () => {
      if (syncDebounceRef.current !== null) {
        window.clearTimeout(syncDebounceRef.current);
        syncDebounceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    syncCode,
    customApiKey,
    settingsDeepgramInput,
    settingsGroqInput,
    selectedModel,
    auditorNotes,
    history,
    glossaryTerms,
    correctionCount,
  ]);

  const toggleCorrection = (key: string, aiMet: boolean) => {
    if (correctionOpenKey === key) {
      setCorrectionOpenKey(null);
      return;
    }
    setCorrectionOpenKey(key);
    setCorrectionVerdict(!aiMet);
    setCorrectionReason('');
    setCorrectionTerms('');
  };

  const handleSaveCorrection = async (e: React.FormEvent, idx: number) => {
    e.preventDefault();
    const item = displayedRecord?.scriptChecklist?.[idx];
    if (!displayedRecord || !item?.point) return;
    await saveAuditorCorrection({
      role: displayedRecord.roleBadge,
      point: item.point,
      aiMet: !!item.met,
      auditorMet: correctionVerdict,
      note: correctionReason.trim() || undefined,
    });
    const terms = correctionTerms.split(',').map((t) => t.trim()).filter(Boolean);
    if (terms.length > 0) await addGlossaryTerms(terms);
    const updated: EvaluationRecord = {
      ...displayedRecord,
      scriptChecklist: displayedRecord.scriptChecklist?.map((c, i) =>
        i === idx ? { ...c, met: correctionVerdict } : c
      ),
    };
    if (standaloneResult) {
      setStandaloneResult(updated);
    } else if (activeQueueItem) {
      updateQueueItem(activeQueueItem.id, { result: updated });
    }
    if (history.some((h) => h.id === updated.id)) {
      persistHistory(history.map((h) => (h.id === updated.id ? updated : h)));
    }
    const key = `${updated.id}:${idx}`;
    setCorrectionSavedKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    setCorrectionOpenKey(null);
    setCorrectionReason('');
    setCorrectionTerms('');
    void refreshLearningMemory();
  };

  const handleAddGlossaryTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    const terms = newGlossaryTerm.split(',').map((t) => t.trim()).filter(Boolean);
    if (terms.length === 0) return;
    await addGlossaryTerms(terms);
    setNewGlossaryTerm('');
    await refreshLearningMemory();
    setMemoryFeedback('Kata khusus berhasil ditambahkan. Aplikasi akan mengingatnya untuk pemeriksaan berikutnya.');
    setTimeout(() => setMemoryFeedback(''), 3000);
  };

  const handleRemoveGlossaryTerm = async (term: string) => {
    setGlossaryTerms((prev) => prev.filter((t) => t !== term));
    await removeGlossaryTerm(term);
    void refreshLearningMemory();
  };

  const handleResetLearningMemory = async () => {
    await clearLearningData();
    setConfirmResetMemory(false);
    setGlossaryTerms([]);
    setCorrectionCount(0);
    setMemoryFeedback('Ingatan belajar sudah dibersihkan.');
    setTimeout(() => setMemoryFeedback(''), 3000);
  };

  const renderRecheckResultPanel = () => {
    if (!recheckResult) return null;
    return (
      <div className="bg-primary-container/40 border border-primary/30 rounded p-gutter-md flex flex-col gap-gutter-sm">
        <p className="font-label text-label-md text-on-surface">Hasil cek audio (100% audio):</p>
        <pre className="bg-surface-container-lowest border border-outline-variant rounded p-gutter-sm font-mono text-mono-md text-on-surface whitespace-pre-wrap break-words max-h-[30vh] overflow-y-auto pr-1">
          {recheckResult.text}
        </pre>
        <div className="flex flex-wrap gap-gutter-sm">
          <button
            type="button"
            onClick={applyRecheckResult}
            className="min-h-[40px] px-gutter-md py-gutter-sm rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center gap-gutter-xs hover:opacity-95 active:scale-[0.99]"
          >
            <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
              check
            </span>
            <span>Terapkan ke Transkrip</span>
          </button>
          <button
            type="button"
            onClick={() => setRecheckResult(null)}
            className="min-h-[40px] px-gutter-md py-gutter-sm rounded border border-outline-variant bg-surface-container-low text-on-surface font-label text-label-md inline-flex items-center gap-gutter-xs hover:bg-surface-container"
          >
            <span>Batal</span>
          </button>
        </div>
      </div>
    );
  };

  const renderAudioRecheckControls = () => isVisualInspection ? null : (
    <div className="flex flex-col gap-gutter-sm bg-surface-container-low border border-outline-variant rounded p-gutter-md">
      <input
        ref={recheckVideoInputRef}
        type="file"
        accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) setReselectedVideoFile(file);
          e.target.value = '';
        }}
        className="hidden"
      />
      <div className="flex flex-col sm:flex-row gap-gutter-sm sm:items-center">
        <button
          type="button"
          disabled={!recheckSourceFile || Boolean(recheckBusyKey) || isEvaluating}
          onClick={() => void handleFullAudioRecheck()}
          className="min-h-[42px] px-gutter-md py-gutter-sm rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-gutter-xs hover:opacity-95 active:scale-[0.99] disabled:opacity-50 shrink-0"
        >
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
            mic
          </span>
          <span>{recheckBusyKey === 'full' ? 'Mentranskrip 100% audio…' : 'Transkrip Ulang (100% Audio)'}</span>
        </button>
        <input
          type="text"
          value={recheckHint}
          onChange={(e) => setRecheckHint(e.target.value)}
          maxLength={120}
          disabled={Boolean(recheckBusyKey) || isEvaluating}
          placeholder="Petunjuk singkat opsional (mis. nominal/nama yang meragukan)…"
          aria-label="Petunjuk singkat opsional untuk cek audio"
          className="flex-1 min-w-0 min-h-[42px] px-gutter-md py-gutter-sm rounded border border-outline-variant bg-surface-container-lowest text-body-md text-on-surface"
        />
      </div>
      {!recheckSourceFile ? (
        <p role="alert" className="bg-tertiary-container text-on-tertiary-container rounded p-gutter-sm text-body-md flex flex-wrap items-center gap-gutter-sm">
          <span>
            File video tidak tersedia untuk hasil ini (mis. dibuka dari Riwayat lama). Pilih ulang file video roleplay-nya
            untuk memakai Cek Audio / Transkrip Ulang.
          </span>
          <button
            type="button"
            onClick={() => recheckVideoInputRef.current?.click()}
            className="min-h-[36px] px-gutter-md py-1 rounded bg-tertiary text-on-tertiary font-label text-label-md inline-flex items-center gap-gutter-xs hover:opacity-95"
          >
            <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
              file_open
            </span>
            <span>Pilih File Video</span>
          </button>
        </p>
      ) : (
        <p className="text-body-sm text-on-surface-variant">
          Sumber audio: <span className="font-label">{recheckSourceFile.name}</span> — cek per baris memakai tombol
          &ldquo;Cek Audio&rdquo; pada timestamp-nya (memakai API Key mandiri tersimpan di perangkat).
        </p>
      )}
      {recheckError && (
        <p role="alert" className="bg-error-container text-on-error-container rounded p-gutter-sm text-body-md">
          {recheckError}
        </p>
      )}
      {recheckAppliedMsg && (
        <p role="status" className="bg-success-container text-on-success-container rounded p-gutter-sm text-body-md">
          {recheckAppliedMsg}
        </p>
      )}
      {recheckResult?.key === 'full' && renderRecheckResultPanel()}
    </div>
  );

  const uncertainFindingTimes = new Set(
    (displayedRecord?.findings || []).filter((f) => f.confidence === 'uncertain').map((f) => f.time)
  );

  const renderTranscriptRows = (maxHeightClass: string) => (
    <div className={`flex flex-col gap-gutter-sm ${maxHeightClass} overflow-y-auto pr-1`}>
      {(displayedRecord?.transcript || []).map((row, idx) => (
        <div
          key={idx}
          className={`flex flex-col gap-gutter-xs ${row.revised ? 'bg-success-container/20 rounded px-1 py-0.5' : ''}`}
        >
          <div className="flex items-start gap-gutter-sm">
            <span className="font-mono text-mono-md bg-primary-container text-on-primary-container px-gutter-xs rounded-sm shrink-0 tabular-nums">
              [{row.time}]
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-body-md text-on-surface-variant break-words">
                <strong className="font-semibold text-on-surface">{row.role}:</strong> {row.text}{' '}
                {row.revised && (
                  <span className="inline-flex align-middle px-1.5 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-[10px] leading-tight">
                    Direvisi Audio
                  </span>
                )}
              </p>
              {row.revised && row.previousText && (
                <details className="accordion-details mt-0.5 text-on-surface-variant">
                  <summary className="cursor-pointer font-label text-[11px] line-clamp-1 break-words">
                    Sebelumnya: {row.previousText}
                  </summary>
                  <p className="text-[12px] break-words">{row.previousText}</p>
                </details>
              )}
            </div>
            {!isVisualInspection && (
            <button
              type="button"
              disabled={!recheckSourceFile || Boolean(recheckBusyKey) || isEvaluating}
              onClick={() => void handleRowAudioRecheck(idx)}
              aria-label={`Cek audio baris ${row.time}`}
              className={`shrink-0 min-h-[32px] px-2 py-1 rounded border font-label text-[11px] inline-flex items-center gap-1 disabled:opacity-50 ${
                uncertainFindingTimes.has(row.time)
                  ? 'bg-tertiary text-on-tertiary border-tertiary font-semibold hover:opacity-95'
                  : 'border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container'
              }`}
            >
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                mic
              </span>
              <span>{recheckBusyKey === `row-${idx}` ? 'Mengecek…' : 'Cek Audio'}</span>
            </button>
            )}
          </div>
          {recheckResult?.key === `row-${idx}` && renderRecheckResultPanel()}
        </div>
      ))}
    </div>
  );

  const renderConfidenceBadge = (confidence?: 'verified' | 'uncertain') =>
    confidence === 'verified' ? (
      <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-[11px] shrink-0">
        Terverifikasi
      </span>
    ) : (
      <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-[11px] shrink-0">
        Perlu Cek
      </span>
    );

  const handleFindingAudioRecheck = (time: string) => {
    const rows = displayedRecord?.transcript || [];
    const sec = parseClockToSec(time);
    const idx = rows.findIndex(
      (r) => r.time === time || (sec != null && parseClockToSec(r.time) === sec)
    );
    if (resultTab === 'summary') setResultTab('transcript');
    if (idx < 0) {
      setRecheckError(`Baris transkrip untuk timestamp ${time} tidak ditemukan, cek audio tidak bisa dimulai.`);
      return;
    }
    void handleRowAudioRecheck(idx);
  };

  const renderAiAccuracyMeter = () => {
    const raw = displayedRecord?.aiAccuracyScore;
    if (raw == null || !Number.isFinite(raw)) return null;
    const score = Math.max(1, Math.min(100, Math.round(raw)));
    const toneClass =
      score >= 85
        ? 'bg-success-container text-on-success-container'
        : score >= 65
          ? 'bg-warning-container text-on-warning-container'
          : 'bg-error-container text-on-error-container';
    const barClass = score >= 85 ? 'bg-success' : score >= 65 ? 'bg-warning' : 'bg-error';
    return (
      <div className={`border-b border-outline-variant px-3.5 sm:px-gutter-lg py-gutter-md flex flex-col gap-gutter-sm ${toneClass}`}>
        <p className="font-label text-label-md">
          Akurasi Analisis AI: <AnimatedAccuracyScore score={score} />
        </p>
        <div
          role="progressbar"
          aria-valuenow={score}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Akurasi Analisis AI ${score}%`}
          className="h-2.5 rounded-full bg-surface-container-lowest/70 overflow-hidden"
        >
          <div className={`h-full rounded-full ${barClass}`} style={{ width: `${score}%` }} />
        </div>
        {displayedRecord?.aiAccuracyReason && (
          <p className="text-body-sm">{displayedRecord.aiAccuracyReason}</p>
        )}
      </div>
    );
  };

  const renderQueueStatusBadge = (item: VideoQueueItem) => {
    switch (item.status) {
      case 'done':
        return (
          <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-[11px] shrink-0">
            Selesai
          </span>
        );
      case 'uploading':
        return (
          <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-[11px] shrink-0">
            Mengunggah ({item.progress}%)
          </span>
        );
      case 'analyzing':
        return (
          <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-[11px] shrink-0">
            Menganalisis...
          </span>
        );
      case 'fallback':
        return (
          <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-[11px] shrink-0">
            Fallback...
          </span>
        );
      case 'error':
        return (
          <span className="px-2 py-0.5 rounded-full bg-error-container text-on-error-container font-label text-[11px] shrink-0">
            {item.statusDetail || 'Gagal'}
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-label text-[11px] shrink-0">
            {item.statusDetail || 'Menunggu'}
          </span>
        );
    }
  };

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-surface flex flex-col">
      {/* Animasi Pembuka & Loading Bar */}
      {isLaunching && (
        <div
          role="status"
          aria-live="polite"
          aria-label="Mempersiapkan aplikasi Evaluator Roleplay BRI"
          className={`fixed inset-0 z-[100] bg-surface-container-lowest flex flex-col items-center justify-center p-gutter-xl overflow-hidden transition-all duration-500 ${
            launchFadeOut ? 'opacity-0 scale-[1.03] pointer-events-none' : 'opacity-100 scale-100'
          }`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-primary/10 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-tertiary/10 blur-3xl"
          />

          <div className="relative w-full max-w-sm flex flex-col items-center text-center gap-gutter-xl">
            <div className="animate-bri-pop relative flex items-center justify-center">
              <span className="absolute w-24 h-24 rounded-full bg-primary/10 animate-ping" aria-hidden="true" />
              <div
                aria-hidden="true"
                className="animate-bri-orbit absolute w-[82px] h-[82px] rounded-[22px] bg-gradient-to-tr from-primary via-tertiary to-primary opacity-40 blur-[2px]"
              />
              <div className="relative w-18 h-18 rounded-2xl bg-gradient-to-br from-primary to-on-primary-container text-on-primary shadow-xl flex items-center justify-center ring-4 ring-surface-container-lowest">
                <span className="material-symbols-outlined text-[38px]" aria-hidden="true">
                  fact_check
                </span>
              </div>
            </div>

            <div className="animate-bri-fade-up flex flex-col items-center gap-gutter-xs">
              <span className="px-gutter-md py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm tracking-wide">
                BANK RAKYAT INDONESIA
              </span>
              <h1 className="font-headline text-headline-lg text-on-surface mt-1">
                Evaluator Roleplay BRI
              </h1>
              <p className="text-body-md text-on-surface-variant">
                Quality Assurance &amp; Service Excellence
              </p>
            </div>

            <div className="animate-bri-fade-up-delayed w-full bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md shadow-xs">
              <div className="flex flex-col gap-gutter-xs">
                <div className="flex items-center justify-between text-body-sm">
                  <span className="font-label text-label-md text-on-surface">{launchStatusText}</span>
                  <span className="font-mono text-mono-md text-primary font-semibold tabular-nums">
                    {launchProgress}%
                  </span>
                </div>
                <div className="relative w-full h-3 rounded-full bg-surface-container overflow-hidden">
                  <div
                    className="relative h-full rounded-full bg-gradient-to-r from-primary via-[#1D74C8] to-tertiary transition-[width] duration-75 overflow-hidden"
                    style={{ width: `${Math.max(5, launchProgress)}%` }}
                  >
                    <span
                      aria-hidden="true"
                      className="animate-bri-shimmer absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-gutter-xs text-left pt-1 border-t border-outline-variant/60">
                {[
                  { label: 'Sistem', doneAt: 25 },
                  { label: 'Panduan', doneAt: 65 },
                  { label: 'Siap Pakai', doneAt: 96 },
                ].map((step) => {
                  const isDone = launchProgress >= step.doneAt;
                  return (
                    <div key={step.label} className="flex items-center gap-1 min-w-0">
                      <span
                        className={`material-symbols-outlined text-[15px] shrink-0 transition-colors duration-200 ${
                          isDone ? 'text-success' : 'text-outline/50'
                        }`}
                        aria-hidden="true"
                      >
                        {isDone ? 'check_circle' : 'radio_button_unchecked'}
                      </span>
                      <span
                        className={`text-body-sm truncate transition-colors duration-200 ${
                          isDone ? 'text-on-surface font-medium' : 'text-on-surface-variant/70'
                        }`}
                      >
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-surface-container-lowest border-b border-outline-variant w-full">
        <div className="max-w-7xl mx-auto px-3 sm:px-gutter-xl py-2.5 sm:py-gutter-md flex flex-wrap items-center justify-between gap-2 sm:gap-gutter-sm">
          <div className="flex items-center gap-2 sm:gap-gutter-sm min-w-0 flex-1 sm:flex-none">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded bg-primary text-on-primary flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[20px] sm:text-[22px]" aria-hidden="true">
                fact_check
              </span>
            </div>
            <div className="min-w-0">
              <h1 className="font-headline text-[15px] sm:text-headline-md text-on-surface truncate leading-tight">
                Evaluator Roleplay BRI
              </h1>
              <p className="text-body-sm text-on-surface-variant hidden sm:block">
                Quality Assurance &amp; Service Excellence
              </p>
            </div>
          </div>

          <div className="order-3 md:order-2 w-full md:w-auto flex items-center">
            <span className="w-full md:w-auto inline-flex items-center justify-center md:justify-start gap-1.5 px-3 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-[11px] sm:text-label-md">
              <span className="material-symbols-outlined text-[14px] sm:text-[15px] shrink-0" aria-hidden="true">
                calendar_month
              </span>
              <span className="sm:hidden">Periode: Sen–Min (Reset Tiap Senin)</span>
              <span className="hidden sm:inline">Periode Aktif: Senin – Minggu (Reset Otomatis Tiap Senin)</span>
            </span>
          </div>

          <div className="order-2 md:order-3 flex items-center gap-1.5 sm:gap-gutter-xs shrink-0">
            <button
              type="button"
              onClick={() => setGuideModalOpen(true)}
              aria-label="Panduan Fitur"
              className="inline-flex items-center justify-center gap-1 min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-gutter-md rounded bg-primary-container/70 border border-primary/25 text-on-primary-container font-label text-label-md hover:bg-primary-container active:scale-[0.98] transition-all duration-state-change"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                help
              </span>
              <span className="hidden sm:inline">Panduan</span>
            </button>

            <button
              type="button"
              onClick={() => setHistoryDrawerOpen(true)}
              aria-label="Riwayat Evaluasi"
              className="inline-flex items-center justify-center gap-1 min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-gutter-md rounded bg-surface-container-low border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container active:scale-[0.98] transition-all duration-state-change"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                history
              </span>
              <span className="hidden sm:inline">Riwayat ({history.length})</span>
              <span className="sm:hidden font-mono text-[12px]">{history.length}</span>
            </button>
            <PWAInstallButton variant="header" />
          </div>
        </div>
      </header>

      {/* Banner status sinkron dari link/QR #sync= — tampil di semua tab */}
      {syncBanner && (
        <div className="w-full max-w-7xl mx-auto px-3 sm:px-gutter-xl pt-3">
          <div
            role={syncBanner.status === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={`rounded-md border px-3.5 py-2.5 flex items-start sm:items-center gap-2.5 shadow-sm ${
              syncBanner.status === 'error'
                ? 'bg-error-container border-error/40 text-on-error-container'
                : syncBanner.status === 'success'
                  ? 'bg-success-container border-success/40 text-on-success-container'
                  : 'bg-primary-container border-primary/30 text-on-primary-container'
            }`}
          >
            <span
              className={`material-symbols-outlined text-[20px] shrink-0 ${
                syncBanner.status === 'syncing' ? 'animate-spin' : ''
              }`}
              aria-hidden="true"
            >
              {syncBanner.status === 'error'
                ? 'error'
                : syncBanner.status === 'success'
                  ? 'check_circle'
                  : 'sync'}
            </span>
            <div className="flex-1 min-w-0">
              <p className="font-label text-label-md">
                {syncBanner.status === 'error'
                  ? 'Sinkron gagal'
                  : syncBanner.status === 'success'
                    ? 'Sinkron berhasil'
                    : 'Sedang menghubungkan perangkat...'}
              </p>
              <p className="text-body-sm break-words">{syncBanner.message}</p>
            </div>
            <button
              type="button"
              onClick={dismissSyncBanner}
              aria-label="Tutup pemberitahuan sinkron"
              className="w-7 h-7 rounded flex items-center justify-center hover:bg-black/10 shrink-0"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                close
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content (pb-24 agar tidak tertutup Bottom Navigation Bar) */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-3 sm:px-gutter-xl pt-3 sm:pt-gutter-xl pb-24">
        {/* VIEW 1: EVALUASI (State selalu terjaga dengan hidden/block saat pindah ke Settings) */}
        <motion.div
          animate={{ opacity: activeBottomTab === 'evaluasi' ? 1 : 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={activeBottomTab === 'evaluasi' ? 'block' : 'hidden'}
        >
        {weeklyResetBanner && (
          <div
            role="status"
            className="mb-gutter-lg bg-tertiary-container border border-tertiary/30 rounded-md p-gutter-md flex items-start justify-between gap-gutter-sm"
          >
            <div className="flex items-start gap-gutter-sm">
              <span
                className="material-symbols-outlined text-[20px] text-on-tertiary-container shrink-0 mt-[2px]"
                aria-hidden="true"
              >
                event_repeat
              </span>
              <p className="text-body-sm text-on-tertiary-container">
                Memasuki minggu baru (Senin) — Panduan roleplay minggu lalu telah dibersihkan otomatis. Silakan unggah
                panduan minggu ini.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setWeeklyResetBanner(false)}
              aria-label="Tutup pemberitahuan"
              className="w-7 h-7 rounded flex items-center justify-center text-on-tertiary-container hover:bg-tertiary/15 shrink-0"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                close
              </span>
            </button>
          </div>
        )}

            {!customApiKey && !useServerDefaultKey ? (
              <section className="max-w-xl mx-auto bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-xl flex flex-col gap-gutter-md shadow-sm">
                <header className="flex items-start gap-gutter-sm">
                  <div className="w-10 h-10 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                      key
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <h2 className="font-headline text-headline-sm text-on-surface">
                      Masukkan Kunci Google Anda (Gratis)
                    </h2>
                    <p className="text-body-sm text-on-surface-variant">
                      Kunci ini adalah kata sandi khusus milik Bapak/Ibu sendiri, gratis dari Google. Memakai kunci
                      pribadi membuat pemeriksaan tidak berebut kuota dengan pengguna lain.
                    </p>
                  </div>
                </header>

                <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1.5 text-body-sm text-on-surface-variant">
                  <p className="font-label text-label-md text-on-surface">Cara mendapatkannya (3 langkah mudah):</p>
                  <p>
                    1. Buka{' '}
                    <a
                      href="https://aistudio.google.com/apikeys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary font-medium underline"
                    >
                      aistudio.google.com/apikeys
                    </a>{' '}
                    lalu masuk dengan akun Google pribadi Bapak/Ibu.
                  </p>
                  <p>
                    2. Bila halaman kunci tidak langsung terbuka, buka{' '}
                    <a
                      href="https://aistudio.google.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary font-medium underline"
                    >
                      aistudio.google.com
                    </a>{' '}
                    lalu klik <strong>Get API key</strong> di kiri bawah, kemudian klik <strong>Create API key</strong>.
                  </p>
                  <p>3. Klik salin (copy) untuk menyalin kodenya, lalu tempelkan di kolom bawah ini.</p>
                </div>

                <form onSubmit={handleSaveInlineApiKey} className="flex flex-col gap-gutter-sm">
                  <label htmlFor="inline-api-key" className="font-label text-label-md text-on-surface">
                    Kunci Google Pribadi Anda
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="inline-api-key"
                      type={showInlineApiKey ? 'text' : 'password'}
                      value={inlineApiKey}
                      onChange={(e) => {
                        setInlineApiKey(e.target.value);
                        if (inlineApiKeyError) setInlineApiKeyError('');
                      }}
                      placeholder="Tempel kunci dari Google di sini..."
                      autoComplete="off"
                      className="w-full min-h-[44px] pl-3 pr-11 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInlineApiKey(!showInlineApiKey)}
                      aria-label={showInlineApiKey ? 'Sembunyikan API Key' : 'Tampilkan API Key'}
                      className="absolute right-2 w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        {showInlineApiKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  {inlineApiKeyError && (
                    <p role="alert" className="text-[12px] text-error font-medium">
                      {inlineApiKeyError}
                    </p>
                  )}
                  <p className="text-[12px] text-on-surface-variant">
                    Tersimpan aman hanya di perangkat Bapak/Ibu sendiri, dan bisa diubah kapan saja di menu{' '}
                    <strong>Pengaturan</strong>.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-gutter-sm pt-1">
                    <button
                      type="submit"
                      disabled={!inlineApiKey.trim()}
                      className="flex-1 min-h-[44px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-lg inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all disabled:opacity-45"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        check_circle
                      </span>
                      <span>Simpan &amp; Mulai Evaluasi</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleUseServerDefaultKey}
                      className="min-h-[44px] px-gutter-md rounded border border-outline-variant bg-surface-container-low text-on-surface-variant font-label text-label-md hover:bg-surface-container active:scale-[0.98] transition-all"
                    >
                      Lewati dulu (pakai kunci bersama)
                    </button>
                  </div>
                </form>
              </section>
            ) : (
            <>
            {/* Navigation Tabs: Tab 1 (Input) & Tab 2 (Hasil Evaluasi) */}
            <nav
              aria-label="Navigasi utama"
              className="mb-gutter-md sm:mb-gutter-lg grid grid-cols-2 sm:flex items-center sm:gap-gutter-sm border-b border-outline-variant"
            >
              <button
                type="button"
                onClick={() => setMainTab('input')}
                className={
                  mainTab === 'input'
                    ? 'relative inline-flex items-center justify-center sm:justify-start gap-1.5 px-2 sm:px-gutter-lg py-2.5 sm:py-gutter-md font-label text-[13px] sm:text-label-lg text-primary -mb-[1px]'
                    : 'relative inline-flex items-center justify-center sm:justify-start gap-1.5 px-2 sm:px-gutter-lg py-2.5 sm:py-gutter-md font-label text-[13px] sm:text-label-lg text-on-surface-variant hover:text-on-surface'
                }
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  upload_file
                </span>
                <span className="truncate">1. Input &amp; Panduan</span>
                {mainTab === 'input' && (
                  <motion.span
                    layoutId="main-tab-indicator"
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-primary"
                    aria-hidden="true"
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => setMainTab('result')}
                className={
                  mainTab === 'result'
                    ? 'relative inline-flex items-center justify-center sm:justify-start gap-1.5 px-2 sm:px-gutter-lg py-2.5 sm:py-gutter-md font-label text-[13px] sm:text-label-lg text-primary -mb-[1px]'
                    : 'relative inline-flex items-center justify-center sm:justify-start gap-1.5 px-2 sm:px-gutter-lg py-2.5 sm:py-gutter-md font-label text-[13px] sm:text-label-lg text-on-surface-variant hover:text-on-surface'
                }
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  fact_check
                </span>
                <span className="truncate">2. Hasil Evaluasi</span>
                {mainTab === 'result' && (
                  <motion.span
                    layoutId="main-tab-indicator"
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-primary"
                    aria-hidden="true"
                  />
                )}
                {doneQueueItems.length > 0 || standaloneResult ? (
                  <span className="px-1.5 py-0.2 rounded-full bg-success text-on-success font-mono text-[10px] shrink-0">
                    {standaloneResult ? '1' : doneQueueItems.length}
                  </span>
                ) : null}
              </button>
            </nav>

            {/* TAB 1: Input Panduan & Antrean Video Peserta (Seimbang 50% / 50%) */}
            <AnimatePresence mode="wait" initial={false}>
            {mainTab === 'input' && (
              <motion.div
                key="main-input"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md sm:gap-gutter-xl items-stretch"
              >
                {/* Kartu 1: Panduan Roleplay Minggu Ini (Support Drag & Drop + Anti-Duplikat) */}
                <motion.section
                  animate={{ scale: isGuideDragging ? 1.01 : 1 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!guideParsing) setIsGuideDragging(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setIsGuideDragging(false);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsGuideDragging(false);
                    if (!guideParsing && e.dataTransfer.files?.length) {
                      void processGuideFiles(Array.from(e.dataTransfer.files));
                    }
                  }}
                  className={`h-full rounded-md p-3.5 sm:p-gutter-lg flex flex-col gap-gutter-md transition-colors duration-state-change ${
                    isGuideDragging
                      ? 'bg-primary-container/50 border-2 border-dashed border-primary'
                      : 'bg-surface-container-lowest border border-outline-variant'
                  }`}
                >
                  <header className="flex items-start justify-between gap-gutter-sm">
                    <div className="min-w-0">
                      <h2 className="font-headline text-headline-sm text-on-surface">
                        Panduan Roleplay Minggu Ini
                      </h2>
                      <p className="text-body-sm text-on-surface-variant mt-gutter-xs">{currentPeriodLabel}</p>
                    </div>
                    <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-primary-container text-on-primary-container font-mono text-mono-md shrink-0">
                      {guides.length} file
                    </span>
                  </header>

                  {guideError && (
                    <div role="alert" className="bg-error-container text-on-error-container rounded p-gutter-sm text-body-sm">
                      {guideError}
                    </div>
                  )}

                  {guides.length > 0 ? (
                    <>
                      <ul className="flex flex-col gap-gutter-sm">
                        {guides.map((g) => (
                          <li
                            key={g.id}
                            className="flex items-center justify-between gap-gutter-sm bg-surface-container-low border border-outline-variant rounded p-gutter-sm"
                          >
                            <div className="flex items-center gap-gutter-sm min-w-0">
                              {g.type === 'image' && g.image ? (
                                <img
                                  src={
                                    g.image.data.startsWith('data:')
                                      ? g.image.data
                                      : `data:${g.image.mimeType};base64,${g.image.data}`
                                  }
                                  alt=""
                                  className="w-10 h-10 rounded object-cover border border-outline-variant shrink-0"
                                />
                              ) : (
                                <span
                                  className={
                                    g.type === 'pdf'
                                      ? 'material-symbols-outlined text-[20px] text-error shrink-0'
                                      : g.type === 'docx' || g.type === 'image'
                                        ? 'material-symbols-outlined text-[20px] text-primary shrink-0'
                                        : 'material-symbols-outlined text-[20px] text-success shrink-0'
                                  }
                                  aria-hidden="true"
                                >
                                  {g.type === 'pdf'
                                    ? 'picture_as_pdf'
                                    : g.type === 'docx'
                                      ? 'description'
                                      : g.type === 'image'
                                        ? 'image'
                                        : 'table_view'}
                                </span>
                              )}
                              <div className="min-w-0">
                                <p className="font-label text-label-md text-on-surface truncate">{g.name}</p>
                                <p className="text-body-sm text-on-surface-variant">{g.meta}</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => persistGuides(guides.filter((item) => item.id !== g.id))}
                              aria-label={`Hapus ${g.name}`}
                              className="inline-flex items-center justify-center w-9 h-9 rounded text-on-surface-variant hover:bg-surface-container hover:text-error active:scale-95 transition-all shrink-0"
                            >
                              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                                delete
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                      <p className="text-body-sm text-on-surface-variant text-center">
                        Seret file skrip tambahan ke kotak ini (.xlsx, .pdf, .docx, atau foto .jpg/.png/.webp)
                      </p>
                    </>
                  ) : (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => !guideParsing && guideInputRef.current?.click()}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && !guideParsing) {
                          e.preventDefault();
                          guideInputRef.current?.click();
                        }
                      }}
                      className="bg-surface-container-low hover:bg-surface-container border-2 border-dashed border-outline-variant rounded-md p-gutter-lg text-center cursor-pointer flex flex-col items-center justify-center gap-gutter-xs transition-colors"
                    >
                      <span className="material-symbols-outlined text-[28px] text-primary" aria-hidden="true">
                        upload_file
                      </span>
                      <p className="font-label text-label-md text-on-surface">
                        Klik di Sini atau Seret File Skrip ke Sini
                      </p>
                      <p className="text-body-sm text-on-surface-variant">
                        Pilih panduan minggu ini (.xlsx, .xls, .pdf, .docx, atau foto checklist .jpg, .jpeg, .png,
                        .webp)
                      </p>
                    </div>
                  )}

                  <input
                    ref={guideInputRef}
                    type="file"
                    multiple
                    accept=".xlsx,.xls,.pdf,.docx,.jpg,.jpeg,.png,.webp"
                    onChange={handleGuideFilesChange}
                    className="hidden"
                  />

                  <div className="mt-auto pt-gutter-sm flex flex-col sm:flex-row gap-gutter-sm">
                    <button
                      type="button"
                      disabled={guideParsing}
                      onClick={() => guideInputRef.current?.click()}
                      className="w-full sm:flex-1 min-h-[44px] px-gutter-md py-gutter-sm rounded bg-primary-container text-on-primary-container border border-outline-variant font-label text-label-md inline-flex items-center justify-center gap-gutter-xs hover:bg-surface-container active:scale-[0.98] transition-all duration-state-change disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        add
                      </span>
                      <span>{guideParsing ? 'Memproses...' : '+ Tambah File (.xlsx/.pdf/.docx/foto)'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={guides.length === 0}
                      onClick={() => persistGuides([])}
                      className="w-full sm:w-auto min-h-[44px] px-gutter-md py-gutter-sm rounded bg-surface-container-low border border-outline-variant text-on-surface-variant font-label text-label-md inline-flex items-center justify-center hover:bg-error-container hover:text-on-error-container active:scale-[0.98] transition-all duration-state-change disabled:opacity-40"
                    >
                      <span>Reset Panduan</span>
                    </button>
                  </div>

                  {/* Catatan Khusus Auditor: collapsible, tersimpan otomatis di bri_auditor_notes */}
                  <div className="border border-outline-variant rounded-md overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={auditorNotesOpen}
                      aria-controls="auditor-notes-panel"
                      onClick={() => setAuditorNotesOpen(!auditorNotesOpen)}
                      className="w-full min-h-[44px] px-gutter-md py-gutter-sm bg-surface-container-low hover:bg-surface-container flex items-center justify-between gap-2 text-left"
                    >
                      <span className="font-label text-label-md text-on-surface inline-flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[18px] text-primary" aria-hidden="true">
                          edit_note
                        </span>
                        <span>Catatan Khusus Auditor</span>
                      </span>
                      <span className="material-symbols-outlined accordion-chevron text-[20px] text-on-surface-variant" aria-hidden="true">
                        expand_more
                      </span>
                    </button>
                    <div
                      id="auditor-notes-panel"
                      className="accordion-panel"
                      data-open={auditorNotesOpen}
                      inert={!auditorNotesOpen}
                    >
                      <div>
                      <div className="p-gutter-md bg-surface-container-lowest border-t border-outline-variant flex flex-col gap-gutter-sm">
                        <label htmlFor="auditor-notes-input" className="text-body-sm text-on-surface-variant">
                          Tuliskan hal penting yang wajib diperiksa aplikasi pada penilaian berikutnya. Tersimpan
                          otomatis di perangkat ini.
                        </label>
                        <textarea
                          id="auditor-notes-input"
                          value={auditorNotes}
                          disabled={isEvaluating}
                          onChange={(e) => {
                            setAuditorNotes(e.target.value);
                            safeSetItem('bri_auditor_notes', e.target.value);
                          }}
                          rows={4}
                          placeholder="misalnya: periksa baik-baik angka yang diulang petugas…"
                          className="w-full px-gutter-md py-gutter-sm rounded border border-outline-variant bg-surface-container-lowest text-body-md text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
                        />
                      </div>
                      </div>
                    </div>
                  </div>

                  {/* Memori AI & Kesiapan Audit: status ringkas di bawah Catatan Khusus Auditor */}
                  <article className="mt-auto border border-outline-variant rounded-md bg-surface-container-low p-gutter-md flex flex-col gap-gutter-sm">
                    <h3 className="font-label text-label-md text-on-surface inline-flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-[18px] text-primary" aria-hidden="true">
                        psychology
                      </span>
                      <span>Ingatan Aplikasi &amp; Kesiapan Pemeriksaan</span>
                    </h3>
                    <ul className="flex flex-col gap-gutter-xs text-body-sm">
                      <li className="flex items-center justify-between gap-gutter-sm">
                        <span className="text-on-surface-variant min-w-0">
                          <span className="font-label text-label-md text-on-surface">Belajar dari koreksi:</span>{' '}
                          {correctionCount} perbaikan auditor · {glossaryTerms.length} kata khusus tersimpan
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveBottomTab('settings');
                            requestAnimationFrame(() => {
                              document.getElementById('settings-learning-memory')?.scrollIntoView({
                                block: 'center',
                                behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                              });
                            });
                          }}
                          aria-label="Buka Pengaturan untuk mengelola ingatan aplikasi"
                          className="inline-flex items-center gap-0.5 shrink-0 text-primary font-label text-label-md hover:underline"
                        >
                          <span>Kelola</span>
                          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                            chevron_right
                          </span>
                        </button>
                      </li>
                      <li className="flex flex-wrap items-center gap-gutter-xs">
                        <span className="font-label text-label-md text-on-surface">Kunci Google Anda:</span>
                        {customApiKeyCount > 0 ? (
                          <span className="px-gutter-sm py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm">
                            Siap dipakai{customApiKeyCount > 1 ? ` (${customApiKeyCount})` : ''}
                          </span>
                        ) : (
                          <span className="px-gutter-sm py-0.5 rounded-full bg-error-container text-on-error-container font-label text-label-sm">
                            Belum diisi
                          </span>
                        )}
                        {(groqApiKeyCount > 0 || deepgramApiKeyCount > 0) && (
                          <span className="text-on-surface-variant">
                            {[
                              groqApiKeyCount > 0 && `Groq aktif (${groqApiKeyCount})`,
                              deepgramApiKeyCount > 0 && `Deepgram aktif (${deepgramApiKeyCount})`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                      </li>
                    </ul>
                  </article>
                </motion.section>

                {/* Kartu 2: Evaluasi Video Peserta (Multi-Video Antrean Maks. 5) */}
                <section className="h-full bg-surface-container-lowest border border-outline-variant rounded-md p-3.5 sm:p-gutter-lg flex flex-col gap-gutter-md">
                  <div className="flex items-center justify-between gap-gutter-sm">
                    <h2 className="font-headline text-headline-sm text-on-surface">Evaluasi Video Peserta</h2>
                    <span className="px-gutter-sm py-0.5 rounded-full bg-primary-container text-on-primary-container font-mono text-[12px]">
                      {videoQueue.length}/{MAX_QUEUE_VIDEOS} video
                    </span>
                  </div>

                  {/* Pilihan Model AI Penilai (Default: Gemini Helium) */}
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex items-center justify-between gap-gutter-xs">
                      <label htmlFor="gemini-model-select" className="font-label text-label-md text-on-surface">
                        Pilih Model AI Penilai
                      </label>
                      <span className="px-gutter-sm py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm">
                        {activeModelInfo.badge}
                      </span>
                    </div>
                    <select
                      id="gemini-model-select"
                      value={selectedModel}
                      disabled={isEvaluating}
                      onChange={(e) => {
                        const nextModel = e.target.value;
                        setSelectedModel(nextModel);
                        safeSetItem(STORAGE_KEYS.MODEL_ID, nextModel);
                      }}
                      className="w-full min-h-[44px] px-gutter-md py-gutter-sm rounded bg-surface-container-lowest border border-outline-variant text-body-md text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
                    >
                      {MODEL_SELECTOR_OPTIONS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>

                    {/* Mode Berpikir: hanya untuk model yang mendukung pilihan manual. */}
                    <label htmlFor="gemini-thinking-select" className="font-label text-label-md text-on-surface">
                      Mode Berpikir
                    </label>
                    {isThinkingLocked ? (
                      <select
                        id="gemini-thinking-select"
                        value="auto"
                        disabled
                        aria-label="Mode Berpikir"
                        className="w-full min-h-[44px] px-gutter-md py-gutter-sm rounded bg-surface-container-low border border-outline-variant text-body-md text-on-surface-variant focus:outline-none disabled:opacity-60"
                      >
                        <option value="auto">
                          {selectedModel === 'auto'
                            ? 'Otomatis (sesuai kebutuhan video)'
                            : 'Otomatis'}
                        </option>
                      </select>
                    ) : (
                      <select
                        id="gemini-thinking-select"
                        value={effectiveThinkingLevel || DEFAULT_THINKING_LEVEL}
                        disabled={isEvaluating}
                        onChange={(e) => {
                          const nextLevel = e.target.value as ThinkingLevelChoice;
                          setThinkingLevel(nextLevel);
                          safeSetItem(THINKING_LEVEL_STORAGE_KEY, nextLevel);
                        }}
                        aria-label="Mode Berpikir"
                        className="w-full min-h-[44px] px-gutter-md py-gutter-sm rounded bg-surface-container-lowest border border-outline-variant text-body-md text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
                      >
                        {THINKING_LEVEL_OPTIONS.map((level) => (
                          <option
                            key={level.id}
                            value={level.id}
                            disabled={!allowedThinkingLevelsForModel.includes(level.id)}
                          >
                            {level.label}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm text-body-sm flex flex-col gap-1">
                      <p className="text-on-success-container">
                        <strong className="font-semibold">Kelebihan:</strong> {activeModelInfo.pros}
                      </p>
                      <p className="text-on-warning-container">
                        <strong className="font-semibold">Kekurangan:</strong> {activeModelInfo.cons}
                      </p>
                    </div>
                  </div>

                  <input
                    ref={videoInputRef}
                    type="file"
                    multiple
                    accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
                    onChange={(e) => addVideosToQueue(Array.from(e.target.files || []))}
                    className="hidden"
                  />

                  {/* Input Ganda: Upload Multi-File + Rekam Tab Browser (Laptop) */}
                  <div className={supportsTabRecording ? 'grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm' : 'grid grid-cols-1'}>
                    <motion.div
                      animate={{ scale: isDragging ? 1.015 : 1 }}
                      transition={{ duration: 0.18, ease: 'easeOut' }}
                      role="button"
                      tabIndex={queueFull || isEvaluating || isRecording ? -1 : 0}
                      onClick={() => !queueFull && !isEvaluating && !isRecording && videoInputRef.current?.click()}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && !queueFull && !isEvaluating && !isRecording) {
                          e.preventDefault();
                          videoInputRef.current?.click();
                        }
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (!queueFull && !isEvaluating && !isRecording) setIsDragging(true);
                      }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDragging(false);
                        if (!queueFull && !isEvaluating && !isRecording && e.dataTransfer.files?.length) {
                          addVideosToQueue(Array.from(e.dataTransfer.files));
                        }
                      }}
                      className={`relative w-full min-h-[112px] p-gutter-md rounded-md border-2 border-dashed flex flex-col items-center justify-center gap-gutter-xs text-center transition-colors duration-state-change ${
                        queueFull || isEvaluating || isRecording
                          ? 'border-outline-variant/50 bg-surface-container-low opacity-50 cursor-not-allowed'
                          : isDragging
                            ? 'border-primary bg-primary-container/50 cursor-pointer'
                            : 'border-outline-variant bg-surface-container-low hover:bg-surface-container cursor-pointer'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[28px] text-primary" aria-hidden="true">
                        cloud_upload
                      </span>
                      <span className="font-label text-label-md text-on-surface">
                        {queueFull ? 'Antrean Penuh (5/5)' : 'Upload Video (Bisa Banyak)'}
                      </span>
                      <span className="text-body-sm text-on-surface-variant">
                        Klik untuk memilih, atau seret 1–5 video (.mp4, .mov, .webm) ke sini
                      </span>
                    </motion.div>

                    {supportsTabRecording && (
                      <button
                        type="button"
                        disabled={queueFull || isEvaluating || isRecording}
                        onClick={handleStartTabRecording}
                        className="w-full min-h-[112px] p-gutter-md rounded-md border-2 border-dashed border-primary/40 bg-primary-container/40 hover:bg-primary-container/70 flex flex-col items-center justify-center gap-gutter-xs text-center transition-colors duration-state-change disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[28px] text-primary" aria-hidden="true">
                          screen_record
                        </span>
                        <span className="font-label text-label-md text-on-primary-container">
                          Rekam Layar / Tab Browser
                        </span>
                        <span className="text-body-sm text-on-surface-variant">
                          {queueFull
                            ? 'Antrean penuh (maks. 5 video)'
                            : 'Di laptop: rekam langsung dari tab Dashboard BRI, tanpa perlu mengunduh video dulu'}
                        </span>
                      </button>
                    )}
                  </div>

                  {supportsTabRecording && !isRecording && (
                    <p className="text-body-sm text-on-surface-variant flex items-start gap-1.5">
                      <span className="material-symbols-outlined text-[16px] text-primary shrink-0 mt-0.5" aria-hidden="true">
                        info
                      </span>
                      <span>
                        Tips merekam dengan suara: 1) Pada kotak pilihan browser, pilih tab Dashboard BRI. 2) Centang{' '}
                        <strong className="font-semibold text-on-surface">&ldquo;Bagikan audio tab&rdquo; (Share tab audio)</strong>{' '}
                        supaya suara percakapan ikut terekam.
                      </span>
                    </p>
                  )}

                  {/* Banner Ekstensi Chrome (Khusus Desktop, tersembunyi di HP) */}
                  <div className="hidden md:flex flex-col gap-gutter-xs bg-primary-container/35 border border-primary/25 rounded-md p-gutter-md">
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="material-symbols-outlined text-[20px] text-primary shrink-0" aria-hidden="true">
                          extension
                        </span>
                        <div className="min-w-0">
                          <p className="font-label text-label-md text-on-surface">
                            Baru! Alat Bantu Chrome untuk Merekam Sekali Klik
                          </p>
                          <p className="text-body-sm text-on-surface-variant">
                            Rekam video dari tab mana saja tanpa bolak-balik ke website — hasil penilaian AI langsung
                            tampil di layar!
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setExtGuideOpen((prev) => !prev)}
                          aria-expanded={extGuideOpen}
                          aria-controls="ext-guide-panel"
                          className="min-h-[36px] px-2.5 rounded border border-outline-variant bg-surface-container-lowest text-on-surface-variant font-label text-label-md hover:bg-surface-container"
                        >
                          {extGuideOpen ? 'Tutup Cara' : 'Cara Pasang'}
                        </button>
                        <a
                          href="/evaluator-bri-extension.zip"
                          download="evaluator-bri-extension.zip"
                          className="min-h-[36px] px-3 rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center gap-1.5 hover:opacity-95"
                        >
                          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                            download
                          </span>
                          <span>Download Ekstensi (.zip)</span>
                        </a>
                      </div>
                    </div>

                    {extNeedsUpdate && (
                      <div
                        role="status"
                        className="mt-1 px-2.5 py-1.5 rounded bg-amber-500/15 border border-amber-500/35 text-body-sm text-on-surface flex items-center gap-2"
                      >
                        <span className="material-symbols-outlined text-[17px] text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">
                          warning
                        </span>
                        <span>
                          Ada versi baru (<code>v{briExtVersion}</code> &rarr; <code>v{EXT_LATEST_VERSION}</code>).
                          Klik <strong>Download Ekstensi (.zip)</strong> lagi, timpa folder lama, lalu klik{' '}
                          <strong>Reload (&#8635;)</strong> di halaman <code>chrome://extensions</code>.
                        </span>
                      </div>
                    )}

                    <div
                      id="ext-guide-panel"
                      className="accordion-panel"
                      data-open={extGuideOpen}
                      inert={!extGuideOpen}
                    >
                      <div>
                      <ol className="mt-1 pt-2 border-t border-primary/15 text-body-sm text-on-surface-variant list-decimal pl-5 flex flex-col gap-1">
                        <li>Klik <strong>Download Ekstensi (.zip)</strong>, lalu buka (ekstrak) file <code>evaluator-bri-extension.zip</code> menjadi satu folder.</li>
                        <li>Di Chrome, ketik <code>chrome://extensions</code> pada bar alamat, lalu nyalakan <strong>Developer mode</strong> di pojok kanan atas.</li>
                        <li>Klik <strong>Load unpacked</strong>, pilih folder hasil ekstrak tadi, lalu pin (sematkan) ikonnya di bar alat Chrome.</li>
                        <li>Buka halaman aplikasi ini satu kali setelah mengunggah skrip — panduan dan kunci Bapak/Ibu akan berpindah sendiri ke alat bantu tersebut.</li>
                      </ol>
                      </div>
                    </div>
                  </div>

                  {/* Indikator Sedang Merekam Tab */}
                  {isRecording && (
                    <div
                      role="status"
                      className="bg-error-container/70 border border-error/40 rounded-md p-gutter-md flex flex-col gap-gutter-sm"
                    >
                      <div className="flex items-center justify-between gap-gutter-sm">
                        <div className="flex items-center gap-gutter-sm">
                          <span className="w-3 h-3 rounded-full bg-error animate-pulse shrink-0" aria-hidden="true" />
                          <span className="font-label text-label-lg text-on-error-container">
                            Sedang Merekam...
                          </span>
                        </div>
                        <span className="font-mono text-mono-md font-semibold text-on-error-container tabular-nums">
                          {formatTimer(recordingSeconds)}
                        </span>
                      </div>

                      {recordingAudioWarning && (
                        <p className="text-body-sm text-on-warning-container bg-warning-container rounded p-gutter-xs">
                          Suara tab tidak ikut terekam. Klik <strong>Batal</strong> di bawah, lalu mulai lagi dan centang
                          &ldquo;Bagikan audio tab&rdquo;.
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-gutter-sm">
                        <button
                          type="button"
                          onClick={handleStopRecording}
                          className="flex-1 min-h-[44px] px-gutter-md py-gutter-sm rounded bg-error text-on-error font-label text-label-md inline-flex items-center justify-center gap-gutter-xs hover:opacity-95"
                        >
                          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                            stop_circle
                          </span>
                          <span>Selesai Rekam</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelRecording}
                          className="min-h-[44px] px-gutter-md py-gutter-sm rounded border border-outline-variant bg-surface-container-lowest text-on-surface font-label text-label-md hover:bg-surface-container"
                        >
                          Batal
                        </button>
                      </div>
                    </div>
                  )}

                  {queueWarning && (
                    <div role="status" className="bg-warning-container text-on-warning-container rounded p-gutter-sm text-body-sm">
                      {queueWarning}
                    </div>
                  )}

                  {/* Daftar Antrean Multi-Video (1 - 5) */}
                  {videoQueue.length > 0 && (
                    <div className="flex flex-col gap-gutter-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-label text-label-md text-on-surface">
                          Antrean Video ({videoQueue.length}/{MAX_QUEUE_VIDEOS})
                        </span>
                        {!isEvaluating && (
                          <button
                            type="button"
                            onClick={() => {
                              setVideoQueue([]);
                              setQueueWarning('');
                            }}
                            className="text-body-sm text-error hover:underline"
                          >
                            Bersihkan Antrean
                          </button>
                        )}
                      </div>
                      <ul className="flex flex-col gap-1.5">
                        {videoQueue.map((item, idx) => (
                          <li
                            key={item.id}
                            className="flex items-center justify-between gap-2 bg-surface-container-low border border-outline-variant rounded p-2"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="w-6 h-6 rounded-full bg-primary-container text-on-primary-container font-mono text-[11px] font-semibold flex items-center justify-center shrink-0">
                                {idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="font-label text-label-md text-on-surface truncate">{item.name}</p>
                                <p className="text-[11px] text-on-surface-variant">
                                  {formatFileSize(item.size)} • Durasi {formatDuration(item.durationSeconds)}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {renderQueueStatusBadge(item)}
                              {!isEvaluating && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveQueueItem(item.id)}
                                  aria-label={`Hapus ${item.name}`}
                                  className="w-7 h-7 rounded flex items-center justify-center text-on-surface-variant hover:text-error hover:bg-error-container/40"
                                >
                                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                    close
                                  </span>
                                </button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="text-[11px] sm:text-body-sm text-on-surface-variant italic">
                    Tips: Untuk video dari dashboard BRI, rekam terpisah per peserta (maks. 5 video) agar AI bisa mengevaluasi dan membuatkan ringkasan WA di tab masing-masing.
                  </p>

                  {isEvaluating && (
                    <div className="bg-primary-container rounded p-gutter-md flex flex-col gap-gutter-sm">
                      <div className="flex items-center justify-between">
                        <span className="font-label text-label-md text-on-primary-container">
                          {activeQueueItem
                            ? `Video ${activeVideoTabIndex + 1}/${videoQueue.length}: ${
                                activeQueueItem.statusDetail || activeQueueStageLabel
                              }`
                            : 'Memproses antrean...'}
                        </span>
                        <span className="font-mono text-mono-md text-on-primary-container tabular-nums">
                          {activeQueuePct}%
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-surface-container-lowest overflow-hidden">
                        <div
                          className="h-2 bg-primary rounded-full transition-all duration-200 ai-progress-shimmer"
                          style={{ width: `${activeQueuePct}%` }}
                        />
                      </div>
                      {renderStageSteps(activeQueueItem?.stage, activeQueueItem?.auditMode)}
                      <div className="flex justify-end pt-1">
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.97 }}
                          onClick={handleCancelEvaluation}
                          className="min-h-[36px] px-gutter-md py-1 rounded border border-error/40 bg-error-container text-on-error-container font-label text-label-md inline-flex items-center gap-gutter-xs hover:opacity-90 active:scale-[0.98] transition-all"
                        >
                          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                            stop_circle
                          </span>
                          <span>Hentikan Analisis</span>
                        </motion.button>
                      </div>
                    </div>
                  )}

                  {evalError && (
                    <div role="alert" className="bg-error-container text-on-error-container rounded p-gutter-sm text-body-sm">
                      {evalError}
                    </div>
                  )}

                  <div className="pt-gutter-sm flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      disabled={isEvaluating || isRecording}
                      onClick={handleStartQueueEvaluation}
                      className="w-full sm:flex-1 min-h-[48px] px-gutter-lg py-gutter-md rounded bg-tertiary text-on-tertiary font-label text-label-lg flex items-center justify-center gap-gutter-sm hover:opacity-95 active:scale-[0.99] transition-all duration-state-change disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                        play_circle
                      </span>
                      <span>
                        {isEvaluating
                          ? 'Sedang Mengevaluasi...'
                          : videoQueue.length > 1
                            ? `Mulai Evaluasi (${videoQueue.length} Video)`
                            : 'Mulai Evaluasi Video'}
                      </span>
                    </motion.button>
                  </div>

                  <p className="text-xs text-slate-400 text-center">
                    Sistem ini adalah AI dan dapat membuat kesalahan. Harap periksa kembali hasil evaluasi sebelum dikirim.
                  </p>
                </section>
              </motion.div>
            )}

            {/* TAB 2: Area Laporan Hasil Evaluasi (Wadah Tab Terpisah per Video) */}
            {mainTab === 'result' && (
              <motion.div
                key="main-result"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="flex flex-col gap-gutter-md sm:gap-gutter-lg"
              >
                {!hasAnyResultOrQueue ? (
                  <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-xl flex flex-col items-center text-center gap-gutter-lg">
                    <div className="w-16 h-16 rounded-full bg-primary-container text-primary flex items-center justify-center">
                      <span className="material-symbols-outlined text-[32px]" aria-hidden="true">
                        analytics
                      </span>
                    </div>
                    <div className="max-w-md flex flex-col gap-gutter-xs">
                      <h2 className="font-headline text-headline-md text-on-surface">
                        Belum Ada Hasil Evaluasi
                      </h2>
                      <p className="text-body-md text-on-surface-variant">
                        Unggah panduan dan tambahkan 1–5 video roleplay di Tab 1, lalu klik Mulai Evaluasi.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-center gap-gutter-sm">
                      <button
                        type="button"
                        onClick={() => setMainTab('input')}
                        className="min-h-[44px] px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-lg hover:opacity-95"
                      >
                        Kembali ke Tab Input
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setStandaloneResult(SAMPLE_RESULT);
                          setResultTab('summary');
                        }}
                        className="min-h-[44px] px-gutter-lg py-gutter-sm rounded border border-outline-variant bg-surface-container-lowest text-primary font-label text-label-lg hover:bg-primary-container"
                      >
                        Lihat Contoh Hasil Evaluasi
                      </button>
                    </div>
                  </section>
                ) : (
                  <section className="flex flex-col gap-gutter-md sm:gap-gutter-lg" aria-label="Hasil Evaluasi">
                    {/* Baris Atas: Salin Semua Ringkasan WA (jika >= 2 video selesai) + Deretan Tab Video 1..5 */}
                    {!standaloneResult && videoQueue.length > 0 && (
                      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3 sm:p-gutter-md flex flex-col gap-gutter-sm">
                        <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                          <div className="flex items-center gap-gutter-xs">
                            <span className="font-label text-label-md text-on-surface">
                              Wadah Hasil per Video ({doneQueueItems.length}/{videoQueue.length} selesai)
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-gutter-xs">
                            {doneQueueItems.length >= 2 && (
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.97 }}
                                onClick={handleCopyAllWhatsApp}
                                className="min-h-[38px] px-gutter-md py-1 rounded bg-success text-on-success font-label text-label-md inline-flex items-center gap-1.5 hover:opacity-95 active:scale-[0.98]"
                              >
                                <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                                  {copiedAllToast ? 'check' : 'content_copy'}
                                </span>
                                <span>
                                  {copiedAllToast ? 'Semua Tersalin ✓' : 'Salin Semua Ringkasan WA'}
                                </span>
                              </motion.button>
                            )}

                            {isEvaluating && (
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.97 }}
                                onClick={handleCancelEvaluation}
                                className="min-h-[38px] px-gutter-md py-1 rounded border border-error/40 bg-error-container text-on-error-container font-label text-label-md inline-flex items-center gap-1 hover:opacity-90"
                              >
                                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                  stop_circle
                                </span>
                                <span>Hentikan</span>
                              </motion.button>
                            )}
                          </div>
                        </div>

                        {/* Deretan Tab Video 1 .. Video 5 */}
                        <div
                          role="tablist"
                          aria-label="Tab hasil per video"
                          className="flex flex-wrap gap-1.5"
                        >
                          {videoQueue.map((item, idx) => {
                            const isActive = idx === activeVideoTabIndex;
                            const isSpinning =
                              item.status === 'uploading' ||
                              item.status === 'analyzing' ||
                              item.status === 'fallback';
                            return (
                              <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                onClick={() => setActiveVideoTabIndex(idx)}
                                className={`min-h-[38px] px-3 py-1.5 rounded font-label text-label-md inline-flex items-center gap-1.5 border transition-all ${
                                  isActive
                                    ? 'bg-primary text-on-primary border-primary shadow-xs'
                                    : 'bg-surface-container-low text-on-surface border-outline-variant hover:bg-surface-container'
                                }`}
                              >
                                {item.status === 'done' && (
                                  <span
                                    className={`material-symbols-outlined text-[16px] ${
                                      isActive ? 'text-on-primary' : 'text-success'
                                    }`}
                                    aria-hidden="true"
                                  >
                                    check_circle
                                  </span>
                                )}
                                {isSpinning && (
                                  <span
                                    className="material-symbols-outlined text-[16px] animate-spin"
                                    aria-hidden="true"
                                  >
                                    progress_activity
                                  </span>
                                )}
                                {item.status === 'error' && (
                                  <span
                                    className={`material-symbols-outlined text-[16px] ${
                                      isActive ? 'text-on-primary' : 'text-error'
                                    }`}
                                    aria-hidden="true"
                                  >
                                    error
                                  </span>
                                )}
                                {item.status === 'waiting' && (
                                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                    schedule
                                  </span>
                                )}
                                <span>Video {idx + 1}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Status Sedang Diproses / Error untuk Tab Video Aktif yang belum selesai */}
                    {!standaloneResult && activeQueueItem && !activeQueueItem.result && (
                      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-xl flex flex-col items-center text-center gap-gutter-md">
                        {activeQueueItem.status === 'error' ? (
                          <>
                            <div className="w-12 h-12 rounded-full bg-error-container text-error flex items-center justify-center">
                              <span className="material-symbols-outlined text-[26px]" aria-hidden="true">
                                error
                              </span>
                            </div>
                            <h3 className="font-headline text-headline-sm text-error">
                              Video {activeVideoTabIndex + 1} ({activeQueueItem.name}) — {activeQueueItem.statusDetail}
                            </h3>
                            <p className="text-body-md text-on-surface-variant max-w-md">
                              {activeQueueItem.error}
                            </p>
                          </>
                        ) : (
                          <>
                            <span
                              className="material-symbols-outlined text-[36px] text-primary animate-spin"
                              aria-hidden="true"
                            >
                              progress_activity
                            </span>
                            <h3 className="font-headline text-headline-sm text-on-surface">
                              Video {activeVideoTabIndex + 1}: {activeQueueItem.name}
                            </h3>
                            <p className="text-body-md text-on-surface-variant">
                              {activeQueueItem.statusDetail || activeQueueStageLabel}
                            </p>
                            {(activeQueueItem.status === 'uploading' || activeQueueItem.status === 'analyzing') && (
                              <div className="w-full max-w-sm flex flex-col gap-1">
                                <div className="w-full h-2.5 rounded-full bg-surface-container overflow-hidden">
                                  <div
                                    className="h-full bg-primary rounded-full transition-all duration-200 ai-progress-shimmer"
                                    style={{ width: `${activeQueuePct}%` }}
                                  />
                                </div>
                                <span className="font-mono text-mono-md text-primary tabular-nums">
                                  {activeQueuePct}%
                                </span>
                              </div>
                            )}
                            {renderStageSteps(activeQueueItem.stage, activeQueueItem.auditMode)}
                          </>
                        )}
                      </div>
                    )}

                    {/* Konten Hasil Evaluasi Terisolasi (Milik Video Tab Aktif atau Standalone) */}
                    {displayedRecord && (
                      <>
                        {/* Header Ringkas Peserta & Reset Video Berikutnya */}
                        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3.5 sm:p-gutter-lg flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                              <p className="text-body-sm text-on-surface-variant">Hasil Evaluasi Peserta</p>
                              {activeQueueItem?.usedModelBadge && !standaloneResult && (
                                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-mono text-[11px]">
                                  {activeQueueItem.usedModelBadge}
                                </span>
                              )}
                              {displayedAuditModeLabel && (
                                <span className="px-2 py-0.5 rounded-full bg-tertiary-container text-on-tertiary-container font-label text-[11px]">
                                  {displayedAuditModeLabel}
                                </span>
                              )}
                            </div>
                            <h2 className="font-headline text-headline-sm sm:text-headline-md text-on-surface break-words">
                              {displayedRecord.participantName}
                            </h2>
                          </div>
                          <div className="grid grid-cols-2 sm:flex items-center gap-gutter-sm w-full sm:w-auto">
                            <button
                              type="button"
                              onClick={() => setMainTab('input')}
                              className="min-h-[42px] px-2.5 sm:px-gutter-md py-gutter-sm rounded border border-outline-variant bg-surface-container-low text-on-surface font-label text-[12px] sm:text-label-md inline-flex items-center justify-center gap-1 hover:bg-surface-container"
                            >
                              <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                                arrow_back
                              </span>
                              <span>Kembali</span>
                            </button>
                            <button
                              type="button"
                              disabled={isEvaluating}
                              onClick={handleResetNextVideo}
                              className="min-h-[42px] px-2.5 sm:px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-[12px] sm:text-label-lg inline-flex items-center justify-center gap-1 hover:opacity-95 active:scale-[0.98] transition-all disabled:opacity-50"
                            >
                              <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                                refresh
                              </span>
                              <span>Antrean Baru</span>
                            </button>
                          </div>
                        </div>

                        {/* Kartu Highlight: Ringkasan Evaluasi Siap Kirim (WhatsApp) */}
                        <article className="bg-success-container/50 border-2 border-success rounded-md p-3.5 sm:p-gutter-lg flex flex-col gap-gutter-md">
                          <header className="flex items-center justify-between gap-gutter-sm">
                            <div>
                              <h3 className="font-headline text-headline-sm text-on-success-container">
                                Ringkasan Evaluasi Siap Kirim (WhatsApp)
                              </h3>
                              <p className="text-body-sm text-on-surface-variant">
                                Siap salin dan kirim ke grup unit kerja
                              </p>
                            </div>
                            <span className="material-symbols-outlined text-[24px] text-success shrink-0" aria-hidden="true">
                              chat
                            </span>
                          </header>

                          <pre className="bg-surface-container-lowest border border-outline-variant rounded p-gutter-md font-mono text-mono-md text-on-surface whitespace-pre-wrap break-words">
                            {(displayedRecord.whatsappLines || []).join('\n')}
                          </pre>

                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.97 }}
                            onClick={() => handleCopyWhatsApp(displayedRecord.whatsappLines)}
                            className="w-full min-h-[48px] px-gutter-lg py-gutter-md rounded bg-success text-on-success font-label text-label-lg flex items-center justify-center gap-gutter-sm hover:opacity-95 active:scale-[0.99] transition-all duration-state-change"
                          >
                            <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                              {copiedToast ? 'check' : 'content_copy'}
                            </span>
                            <span>{copiedToast ? 'Tersalin ✓' : 'Copy Ringkasan WhatsApp'}</span>
                          </motion.button>
                        </article>

                        {/* Sub-Tab Pemisah: Ringkasan & SLA | Transkrip & Gestur | Laporan Lengkap AI */}
                        <div className="bg-surface-container-lowest border border-outline-variant rounded-md overflow-hidden">
                          {renderAiAccuracyMeter()}
                          <div
                            role="tablist"
                            aria-label="Detail laporan evaluasi"
                            className="grid grid-cols-3 sm:flex border-b border-outline-variant bg-surface-container-low px-1.5 sm:px-gutter-sm pt-1.5 sm:pt-gutter-sm gap-1 sm:gap-gutter-xs"
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={resultTab === 'summary'}
                              onClick={() => setResultTab('summary')}
                              className={
                                resultTab === 'summary'
                                  ? 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t bg-surface-container-lowest border border-b-0 border-outline-variant font-label text-[11px] sm:text-label-md text-primary text-center truncate'
                                  : 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t font-label text-[11px] sm:text-label-md text-on-surface-variant hover:text-on-surface text-center truncate'
                              }
                            >
                              <span className="sm:hidden">1. SLA &amp; Temuan</span>
                              <span className="hidden sm:inline">1. Skenario, SLA &amp; Temuan</span>
                            </button>

                            <button
                              type="button"
                              role="tab"
                              aria-selected={resultTab === 'transcript'}
                              onClick={() => setResultTab('transcript')}
                              className={
                                resultTab === 'transcript'
                                  ? 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t bg-surface-container-lowest border border-b-0 border-outline-variant font-label text-[11px] sm:text-label-md text-primary text-center truncate'
                                  : 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t font-label text-[11px] sm:text-label-md text-on-surface-variant hover:text-on-surface text-center truncate'
                              }
                            >
                              <span className="sm:hidden">2. Transkrip</span>
                              <span className="hidden sm:inline">2. Transkrip &amp; Gestur</span>
                            </button>

                            <button
                              type="button"
                              role="tab"
                              aria-selected={resultTab === 'full'}
                              onClick={() => setResultTab('full')}
                              className={
                                resultTab === 'full'
                                  ? 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t bg-surface-container-lowest border border-b-0 border-outline-variant font-label text-[11px] sm:text-label-md text-primary text-center truncate'
                                  : 'px-1.5 sm:px-gutter-md py-2 sm:py-gutter-sm rounded-t font-label text-[11px] sm:text-label-md text-on-surface-variant hover:text-on-surface text-center truncate'
                              }
                            >
                              <span className="sm:hidden">3. Laporan AI</span>
                              <span className="hidden sm:inline">3. Laporan Lengkap AI</span>
                            </button>
                          </div>

                          {/* Sub-tab 1: Identifikasi Skenario, Status SLA & Catatan Ketidaksesuaian */}
                          {resultTab === 'summary' && (
                            <div className="p-3.5 sm:p-gutter-lg flex flex-col gap-gutter-lg">
                              <div className="flex flex-col gap-gutter-md">
                                <header className="flex flex-wrap items-center justify-between gap-gutter-sm border-b border-outline-variant pb-gutter-sm">
                                  <h3 className="font-headline text-headline-sm text-primary">
                                    Identifikasi Skenario &amp; Status SLA
                                  </h3>
                                  <span className="px-gutter-md py-gutter-xs rounded-full bg-primary-container text-on-primary-container font-label text-label-md">
                                    {displayedRecord.roleBadge}
                                  </span>
                                </header>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                                  <div className="bg-surface-container-low rounded p-gutter-md">
                                    <p className="text-body-sm text-on-surface-variant">File Panduan Acuan</p>
                                    <p className="font-label text-label-lg text-on-surface mt-gutter-xs">
                                      {displayedRecord.guideFile}
                                    </p>
                                  </div>
                                  <div className="bg-success-container/60 rounded p-gutter-md">
                                    <p className="text-body-sm text-on-success-container">
                                      Status SLA &amp; Kepatuhan Teknis
                                    </p>
                                    <p className="font-label text-label-lg text-on-success-container mt-gutter-xs">
                                      {displayedRecord.slaStatus}
                                    </p>
                                    <p className="text-body-sm text-on-success-container">
                                      {displayedRecord.technicalStatus}
                                    </p>
                                  </div>
                                </div>
                              </div>

                              {unverifiableNonVideoItems.length > 0 && (
                                <div className="flex flex-col gap-gutter-md">
                                  <header className="border-b border-outline-variant pb-gutter-sm">
                                    <h3 className="font-headline text-headline-sm text-primary">
                                      Tidak Dapat Diverifikasi dari Video
                                    </h3>
                                    <p className="text-body-sm text-on-surface-variant mt-gutter-xs">
                                      Poin berikut tidak bisa dibuktikan dari video — periksa langsung di lokasi.
                                    </p>
                                  </header>
                                  <ul className="flex flex-col gap-gutter-sm">
                                    {unverifiableNonVideoItems.map((item, idx) => (
                                      <motion.li
                                        key={`${item.point}-${idx}`}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                          duration: 0.18,
                                          ease: 'easeOut',
                                          delay: Math.min(idx * 0.03, 0.3),
                                        }}
                                        className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm"
                                      >
                                        <span className="text-body-md text-on-surface min-w-0">{item.point}</span>
                                        <span className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant border border-outline-variant font-label text-[11px] shrink-0">
                                          Cek Fisik
                                        </span>
                                      </motion.li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {displayedRecord.scriptChecklist && displayedRecord.scriptChecklist.length > 0 && (
                                <div className="flex flex-col gap-gutter-md">
                                  <header className="border-b border-outline-variant pb-gutter-sm">
                                    <h3 className="font-headline text-headline-sm text-primary">
                                      Checklist Skrip
                                    </h3>
                                    <p className="text-body-sm text-on-surface-variant mt-gutter-xs">
                                      Tidak setuju dengan penilaian AI? Klik Koreksi untuk menilai ulang poin ini.
                                    </p>
                                  </header>
                                  <ul className="flex flex-col gap-gutter-sm">
                                    {displayedRecord.scriptChecklist.map((item, idx) => {
                                      const corrKey = `${displayedRecord.id}:${idx}`;
                                      const isOpen = correctionOpenKey === corrKey;
                                      const baseId = `correction-${displayedRecord.id.replace(/[^A-Za-z0-9_-]/g, '-')}-${idx}`;
                                      return (
                                        <motion.li
                                          key={`${item.point}-${idx}`}
                                          initial={{ opacity: 0, y: 6 }}
                                          animate={{ opacity: 1, y: 0 }}
                                          transition={{
                                            duration: 0.18,
                                            ease: 'easeOut',
                                            delay: Math.min(idx * 0.03, 0.3),
                                          }}
                                          className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col gap-gutter-sm"
                                        >
                                          <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                                            <span className="text-body-md text-on-surface min-w-0">{item.point}</span>
                                            <span className="inline-flex flex-wrap items-center gap-1.5 shrink-0">
                                              {correctionSavedKeys.includes(corrKey) && (
                                                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-[11px]">
                                                  Koreksi auditor
                                                </span>
                                              )}
                                              <span
                                                className={`px-2 py-0.5 rounded-full font-label text-[11px] ${
                                                  item.met
                                                    ? 'bg-success-container text-on-success-container'
                                                    : 'bg-error-container text-on-error-container'
                                                }`}
                                              >
                                                {item.met ? 'Sesuai' : 'Gagal'}
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() => toggleCorrection(corrKey, !!item.met)}
                                                aria-expanded={isOpen}
                                                aria-controls={`${baseId}-form`}
                                                aria-label={`Koreksi poin ${item.point || ''}`}
                                                className="min-h-[32px] px-2 py-1 rounded border border-outline-variant bg-surface-container-lowest text-on-surface font-label text-[11px] inline-flex items-center gap-1 hover:bg-surface-container"
                                              >
                                                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                                                  fact_check
                                                </span>
                                                <span>Koreksi</span>
                                              </button>
                                            </span>
                                          </div>
                                          {(item.evidence || item.timestamp) && (
                                            <p className="text-body-sm text-on-surface-variant break-words">
                                              {item.timestamp ? `[${item.timestamp}] ` : ''}
                                              {item.evidence}
                                            </p>
                                          )}
                                          {isOpen && (
                                            <motion.form
                                              id={`${baseId}-form`}
                                              onSubmit={(e) => void handleSaveCorrection(e, idx)}
                                              aria-label={`Form koreksi auditor: ${item.point || ''}`}
                                              initial={{ opacity: 0, y: 6 }}
                                              animate={{ opacity: 1, y: 0 }}
                                              transition={{ duration: 0.18, ease: 'easeOut' }}
                                              className="flex flex-col gap-gutter-sm border-t border-outline-variant pt-gutter-sm"
                                            >
                                              <fieldset>
                                                <legend className="font-label text-label-md text-on-surface">
                                                  Verdict auditor
                                                </legend>
                                                <div className="flex flex-wrap gap-gutter-md mt-1">
                                                  <label
                                                    htmlFor={`${baseId}-sesuai`}
                                                    className="inline-flex items-center gap-1.5 text-body-md text-on-surface cursor-pointer"
                                                  >
                                                    <input
                                                      id={`${baseId}-sesuai`}
                                                      name={`${baseId}-verdict`}
                                                      type="radio"
                                                      checked={correctionVerdict}
                                                      onChange={() => setCorrectionVerdict(true)}
                                                    />
                                                    <span>Seharusnya Sesuai</span>
                                                  </label>
                                                  <label
                                                    htmlFor={`${baseId}-gagal`}
                                                    className="inline-flex items-center gap-1.5 text-body-md text-on-surface cursor-pointer"
                                                  >
                                                    <input
                                                      id={`${baseId}-gagal`}
                                                      name={`${baseId}-verdict`}
                                                      type="radio"
                                                      checked={!correctionVerdict}
                                                      onChange={() => setCorrectionVerdict(false)}
                                                    />
                                                    <span>Seharusnya Gagal</span>
                                                  </label>
                                                </div>
                                              </fieldset>
                                              <div className="flex flex-col gap-1">
                                                <label htmlFor={`${baseId}-reason`} className="font-label text-label-md text-on-surface">
                                                  Alasan singkat (opsional)
                                                </label>
                                                <input
                                                  id={`${baseId}-reason`}
                                                  name="reason"
                                                  type="text"
                                                  value={correctionReason}
                                                  onChange={(e) => setCorrectionReason(e.target.value)}
                                                  maxLength={200}
                                                  placeholder="Mis. terdengar jelas di audio pada timestamp ini…"
                                                  className="w-full min-h-[40px] px-3 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface focus:outline-none focus:border-primary"
                                                />
                                              </div>
                                              <div className="flex flex-col gap-1">
                                                <label htmlFor={`${baseId}-terms`} className="font-label text-label-md text-on-surface">
                                                  Istilah salah dengar (opsional)
                                                </label>
                                                <input
                                                  id={`${baseId}-terms`}
                                                  name="glossaryTerms"
                                                  type="text"
                                                  value={correctionTerms}
                                                  onChange={(e) => setCorrectionTerms(e.target.value)}
                                                  placeholder="IKD, Qlola"
                                                  aria-describedby={`${baseId}-terms-help`}
                                                  className="w-full min-h-[40px] px-3 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface focus:outline-none focus:border-primary"
                                                />
                                                <p id={`${baseId}-terms-help`} className="text-body-sm text-on-surface-variant">
                                                  Pisahkan dengan koma — langsung ditambah ke daftar kata khusus.
                                                </p>
                                              </div>
                                              <div className="flex flex-wrap gap-gutter-sm">
                                                <button
                                                  type="submit"
                                                  className="min-h-[36px] px-3 rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center gap-1 hover:opacity-95 active:scale-[0.98]"
                                                >
                                                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                                    save
                                                  </span>
                                                  <span>Simpan Koreksi</span>
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => setCorrectionOpenKey(null)}
                                                  className="min-h-[36px] px-3 rounded border border-outline-variant bg-surface-container-lowest text-on-surface font-label text-label-md hover:bg-surface-container"
                                                >
                                                  Batal
                                                </button>
                                              </div>
                                            </motion.form>
                                          )}
                                        </motion.li>
                                      );
                                    })}
                                  </ul>
                                </div>
                              )}

                              <div className="flex flex-col gap-gutter-md">
                                <header className="border-b border-outline-variant pb-gutter-sm">
                                  <h3 className="font-headline text-headline-sm text-primary">
                                    Catatan Evaluasi Ketidaksesuaian
                                  </h3>
                                </header>
                                {displayedRecord.findings && displayedRecord.findings.length > 0 ? (
                                  <div className="flex flex-col gap-gutter-md">
                                    {displayedRecord.findings.map((f, idx) => (
                                      <motion.div
                                        key={idx}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                          duration: 0.18,
                                          ease: 'easeOut',
                                          delay: Math.min(idx * 0.03, 0.3),
                                        }}
                                        className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col gap-gutter-sm"
                                      >
                                        <div className="flex flex-wrap items-center gap-gutter-sm">
                                          <span className="font-mono text-mono-md bg-tertiary-container text-on-tertiary-container px-gutter-sm py-gutter-xs rounded-sm tabular-nums">
                                            Timestamp {f.time}
                                          </span>
                                          {renderConfidenceBadge(f.confidence)}
                                          {!isVisualInspection && (
                                          <button
                                            type="button"
                                            disabled={!recheckSourceFile || Boolean(recheckBusyKey) || isEvaluating}
                                            onClick={() => handleFindingAudioRecheck(f.time)}
                                            aria-label={`Cek audio temuan ${f.time}`}
                                            className={`shrink-0 min-h-[32px] px-2 py-1 rounded border font-label text-[11px] inline-flex items-center gap-1 disabled:opacity-50 ${
                                              f.confidence === 'verified'
                                                ? 'border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                                                : 'bg-tertiary text-on-tertiary border-tertiary font-semibold hover:opacity-95'
                                            }`}
                                          >
                                            <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                                              mic
                                            </span>
                                            <span>
                                              {recheckBusyKey &&
                                              Number(recheckBusyKey.replace('row-', '')) ===
                                                (displayedRecord?.transcript || []).findIndex(
                                                  (r) => r.time === f.time
                                                )
                                                ? 'Mengecek…'
                                                : 'Cek Audio'}
                                            </span>
                                          </button>
                                          )}
                                        </div>
                                        <div>
                                          <p className="font-label text-label-md text-error">Salah karena apa?</p>
                                          <p className="text-body-md text-on-surface mt-gutter-xs">{f.wrong}</p>
                                        </div>
                                        <div>
                                          <p className="font-label text-label-md text-success">Seharusnya apa?</p>
                                          <p className="text-body-md text-on-surface mt-gutter-xs">{f.shouldBe}</p>
                                        </div>
                                      </motion.div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="bg-success-container/40 border border-success/30 rounded p-gutter-md text-body-md text-on-success-container">
                                    Tidak ada ketidaksesuaian script yang ditemukan — sudah sesuai kriteria utama.
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                          {/* Sub-tab 2: Transkrip Lengkap & Gestur */}
                          {resultTab === 'transcript' && (
                            <div className="p-gutter-lg flex flex-col gap-gutter-md">
                              <header className="border-b border-outline-variant pb-gutter-sm">
                                <h3 className="font-headline text-headline-sm text-primary">
                                  Transkrip Lengkap &amp; Gestur
                                </h3>
                              </header>
                              {renderAudioRecheckControls()}
                              {displayedRecord.transcript && displayedRecord.transcript.length > 0 ? (
                                renderTranscriptRows('max-h-[60vh]')
                              ) : (
                                <p className="text-body-md text-on-surface-variant">
                                  Transkrip terstruktur tidak tersedia. Silakan lihat di tab &ldquo;3. Laporan Lengkap AI&rdquo;.
                                </p>
                              )}
                            </div>
                          )}

                          {/* Sub-tab 3: Laporan Lengkap Evaluator AI */}
                          {resultTab === 'full' && (
                            <div className="p-3.5 sm:p-gutter-lg flex flex-col gap-gutter-lg">
                              <header className="border-b border-outline-variant pb-gutter-sm">
                                <h3 className="font-headline text-headline-sm text-primary">
                                  Laporan Lengkap Evaluator AI
                                </h3>
                              </header>

                              {renderAudioRecheckControls()}

                              {/* Bagian 1: Rincian Perkataan / Transkrip Lengkap */}
                              <section className="flex flex-col gap-gutter-sm">
                                <h4 className="font-headline text-title-md text-on-surface border-b border-outline-variant pb-gutter-xs">
                                  1. Rincian Perkataan / Transkrip Lengkap
                                </h4>
                                {displayedRecord.transcript && displayedRecord.transcript.length > 0 ? (
                                  <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md">
                                    {renderTranscriptRows('max-h-[45vh]')}
                                  </div>
                                ) : (
                                  <p className="text-body-md text-on-surface-variant">
                                    Transkrip dialog terstruktur tidak tersedia.
                                  </p>
                                )}
                              </section>

                              {/* Bagian 2: Catatan Kesalahan & Timestamp */}
                              <section className="flex flex-col gap-gutter-sm">
                                <h4 className="font-headline text-title-md text-on-surface border-b border-outline-variant pb-gutter-xs">
                                  2. Catatan Kesalahan &amp; Timestamp
                                </h4>
                                {displayedRecord.findings && displayedRecord.findings.length > 0 ? (
                                  <div className="flex flex-col gap-gutter-md">
                                    {displayedRecord.findings.map((f, idx) => (
                                      <motion.div
                                        key={idx}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                          duration: 0.18,
                                          ease: 'easeOut',
                                          delay: Math.min(idx * 0.03, 0.3),
                                        }}
                                        className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col gap-gutter-sm"
                                      >
                                        <div className="flex flex-wrap items-center gap-gutter-sm">
                                          <span className="font-mono text-mono-md bg-tertiary-container text-on-tertiary-container px-gutter-sm py-gutter-xs rounded-sm tabular-nums">
                                            Timestamp {f.time}
                                          </span>
                                          {renderConfidenceBadge(f.confidence)}
                                          {!isVisualInspection && (
                                          <button
                                            type="button"
                                            disabled={!recheckSourceFile || Boolean(recheckBusyKey) || isEvaluating}
                                            onClick={() => handleFindingAudioRecheck(f.time)}
                                            aria-label={`Cek audio temuan ${f.time}`}
                                            className={`shrink-0 min-h-[32px] px-2 py-1 rounded border font-label text-[11px] inline-flex items-center gap-1 disabled:opacity-50 ${
                                              f.confidence === 'verified'
                                                ? 'border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                                                : 'bg-tertiary text-on-tertiary border-tertiary font-semibold hover:opacity-95'
                                            }`}
                                          >
                                            <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                                              mic
                                            </span>
                                            <span>
                                              {recheckBusyKey &&
                                              Number(recheckBusyKey.replace('row-', '')) ===
                                                (displayedRecord?.transcript || []).findIndex(
                                                  (r) => r.time === f.time
                                                )
                                                ? 'Mengecek…'
                                                : 'Cek Audio'}
                                            </span>
                                          </button>
                                          )}
                                        </div>
                                        <div>
                                          <p className="font-label text-label-md text-error">Salah karena apa?</p>
                                          <p className="text-body-md text-on-surface mt-gutter-xs">{f.wrong}</p>
                                        </div>
                                        <div>
                                          <p className="font-label text-label-md text-success">Seharusnya apa?</p>
                                          <p className="text-body-md text-on-surface mt-gutter-xs">{f.shouldBe}</p>
                                        </div>
                                      </motion.div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="bg-success-container/40 border border-success/30 rounded p-gutter-md text-body-md text-on-success-container">
                                    Tidak ada ketidaksesuaian script yang ditemukan — sudah sesuai kriteria utama.
                                  </div>
                                )}
                              </section>

                              {/* Bagian 3: Format Ringkasan Siap Kirim WhatsApp */}
                              <section className="flex flex-col gap-gutter-sm">
                                <div className="flex items-center justify-between gap-gutter-sm border-b border-outline-variant pb-gutter-xs">
                                  <h4 className="font-headline text-title-md text-on-surface">
                                    3. Format Ringkasan Siap Kirim WhatsApp
                                  </h4>
                                  <motion.button
                                    type="button"
                                    whileTap={{ scale: 0.97 }}
                                    onClick={() => handleCopyWhatsApp(displayedRecord.whatsappLines)}
                                    className="px-gutter-md py-gutter-xs rounded bg-success text-on-success font-label text-label-md flex items-center gap-gutter-xs hover:opacity-95 active:scale-[0.99] transition-all duration-state-change shrink-0"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      {copiedToast ? 'check' : 'content_copy'}
                                    </span>
                                    <span>{copiedToast ? 'Tersalin ✓' : 'Salin WhatsApp'}</span>
                                  </motion.button>
                                </div>
                                <pre className="bg-surface-container-low border border-outline-variant rounded p-gutter-md font-mono text-mono-md text-on-surface whitespace-pre-wrap break-words">
                                  {cleanWhatsAppText(displayedRecord.whatsappLines || []) ||
                                    'Tidak ada revisi, sudah sesuai semua kriteria.'}
                                </pre>
                              </section>

                              {displayedRecord.rawMarkdown && (
                                <details className="accordion-details border border-outline-variant rounded p-gutter-md bg-surface-container-low">
                                  <summary className="cursor-pointer font-label text-label-md text-on-surface-variant">
                                    Lihat Laporan Lengkap Apa Adanya
                                  </summary>
                                  <pre className="mt-gutter-sm text-body-sm text-on-surface whitespace-pre-wrap break-words font-mono max-h-[45vh] overflow-y-auto pr-1">
                                    {displayedRecord.rawMarkdown}
                                  </pre>
                                </details>
                              )}
                            </div>
                          )}
                        </div>

                        <p className="text-xs text-slate-400 text-center">
                          Sistem ini adalah AI dan dapat membuat kesalahan. Harap periksa kembali hasil evaluasi sebelum dikirim.
                        </p>
                      </>
                    )}
                  </section>
                )}
              </motion.div>
            )}
            </AnimatePresence>
            </>
            )}
        </motion.div>

        {/* VIEW 2: SETTINGS */}
        <motion.div
          animate={{ opacity: activeBottomTab === 'settings' ? 1 : 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={activeBottomTab === 'settings' ? 'block' : 'hidden'}
        >
          <div className="max-w-2xl mx-auto flex flex-col gap-gutter-lg">
            {/* Header Halaman Settings */}
            <div className="flex items-center justify-between gap-gutter-sm">
              <div>
                <h2 className="font-headline text-headline-md text-on-surface">Pengaturan &amp; Bantuan</h2>
                <p className="text-body-sm text-on-surface-variant">
                  Atur kunci Google Anda, simpanan di perangkat, catatan pembaruan, dan bantuan
                </p>
              </div>
              <span className="px-gutter-sm py-1 rounded-full bg-primary-container text-on-primary-container font-mono text-[11px] font-semibold shrink-0">
                v{CURRENT_APP_VERSION}
              </span>
            </div>

            {/* Kartu 0: Konfigurasi API Key Gemini (Per Pengguna) */}
            <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md">
              <header className="flex flex-wrap items-start justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm">
                  <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      key
                    </span>
                  </div>
                  <div>
                    <h3 className="font-headline text-headline-sm text-on-surface">
                      Kunci Google (Gemini) untuk Pemeriksaan
                    </h3>
                    <p className="text-body-sm text-on-surface-variant">
                      Sebaiknya setiap orang memakai kunci pribadi sendiri agar kuotanya tidak berebut. Boleh mengisi
                      lebih dari satu kunci — bila kunci pertama kuotanya habis, aplikasi otomatis pindah ke kunci
                      berikutnya.
                    </p>
                  </div>
                </div>

                {customApiKey ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-success-container text-on-success-container font-label text-[11px]">
                    <span className="w-2 h-2 rounded-full bg-success" aria-hidden="true" />
                    {customApiKeyCount > 1 ? `${customApiKeyCount} Kunci Aktif` : 'Kunci Pribadi Aktif'}
                  </span>
                ) : useServerDefaultKey ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-[11px]">
                    <span className="w-2 h-2 rounded-full bg-primary" aria-hidden="true" />
                    Pakai kunci bersama
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-warning-container text-on-warning-container font-label text-[11px]">
                    <span className="w-2 h-2 rounded-full bg-warning" aria-hidden="true" />
                    Belum Diatur
                  </span>
                )}
              </header>

              <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1 text-body-sm text-on-surface-variant">
                <p>
                  <strong className="text-on-surface">Untuk apa kunci ini?</strong> Kunci Google{' '}
                  <strong className="text-on-surface">wajib</strong> diisi agar aplikasi bisa menilai video, gambar,
                  dan skrip Bapak/Ibu.
                </p>
              </div>

              {apiKeyFeedback && (
                <div
                  role="status"
                  className={`rounded p-gutter-sm text-body-sm ${
                    apiKeyFeedback.startsWith('Error:')
                      ? 'bg-error-container text-on-error-container'
                      : 'bg-success-container text-on-success-container'
                  }`}
                >
                  {apiKeyFeedback}
                </div>
              )}

              <form onSubmit={handleSaveSettingsApiKey} className="flex flex-col gap-gutter-sm">
                <label htmlFor="settings-gemini-api-key" className="font-label text-label-md text-on-surface">
                  Kunci Google (Gemini) — boleh lebih dari satu
                </label>
                <div className="relative flex items-start">
                  {/* textarea tidak mengenal type=password; masking via -webkit-text-security saat disembunyikan */}
                  <textarea
                    id="settings-gemini-api-key"
                    rows={3}
                    value={settingsApiInput}
                    onChange={(e) => setSettingsApiInput(e.target.value)}
                    placeholder={'Tempel kunci di sini, satu kunci per baris (atau pisahkan dengan koma)...'}
                    autoComplete="off"
                    spellCheck={false}
                    style={{ WebkitTextSecurity: showSettingsApiKey ? 'none' : 'disc' } as React.CSSProperties}
                    className="w-full min-h-[42px] pl-3 pr-11 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSettingsApiKey(!showSettingsApiKey)}
                    aria-label={showSettingsApiKey ? 'Sembunyikan API Key' : 'Tampilkan API Key'}
                    className="absolute right-2 top-2 w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      {showSettingsApiKey ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
                <p className="text-body-sm text-on-surface-variant">
                  Satu kunci per baris, atau pisahkan dengan koma.
                  {parseGeminiApiKeys(settingsApiInput).length > 1 &&
                    ` (${parseGeminiApiKeys(settingsApiInput).length} kunci terdeteksi — kunci paling atas dipakai lebih dulu).`}
                </p>
                {keyStatuses.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-outline-variant bg-surface-container-low px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {keyStatuses.map((ks, idx) => {
                        const badgeClass =
                          ks.status === 'invalid'
                            ? 'bg-error-container text-on-error-container'
                            : ks.status === 'rate_limited'
                              ? 'bg-warning-container text-on-warning-container'
                              : 'bg-success-container text-on-success-container';
                        const statusText =
                          ks.status === 'invalid'
                            ? 'Tidak berlaku'
                            : ks.status === 'rate_limited'
                              ? 'Kuota habis hari ini'
                              : `Aktif • dipakai ${ks.todayCount}x hari ini`;
                        return (
                          <span
                            key={`${idx}-${ks.maskedKey}`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-label text-[11px] ${badgeClass}`}
                          >
                            <span className="font-mono opacity-80">#{idx + 1} {ks.maskedKey}</span>
                            <span>·</span>
                            <span>{statusText}</span>
                          </span>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        resetGeminiKeyStatuses();
                        setKeyStatuses(getGeminiKeyStatuses(parseGeminiApiKeys(customApiKey)));
                      }}
                      className="text-[11px] font-label text-primary hover:underline shrink-0"
                    >
                      Atur ulang hitungan
                    </button>
                  </div>
                )}
                <div className="flex flex-col sm:flex-row gap-gutter-sm">
                  <button
                    type="submit"
                    className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      save
                    </span>
                    <span>Simpan API Key</span>
                  </button>
                  <button
                    type="button"
                    disabled={!customApiKey && !useServerDefaultKey}
                    onClick={() => setConfirmDeleteApiKey(true)}
                    className="min-h-[40px] px-gutter-md rounded border border-outline-variant bg-surface-container-lowest text-on-surface-variant font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-surface-container active:scale-[0.98] transition-all disabled:opacity-45"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      delete_outline
                    </span>
                    <span>Hapus Kunci Saya</span>
                  </button>
                </div>
                {confirmOverwriteApiKey && (
                  <div role="alert" className="bg-warning-container text-on-warning-container rounded p-gutter-sm text-body-sm flex flex-wrap items-center gap-gutter-sm">
                    <span>
                      Ganti {customApiKeyCount} kunci lama dengan {parseGeminiApiKeys(settingsApiInput).length} kunci
                      baru?
                    </span>
                    <button
                      type="button"
                      onClick={() => doSaveSettingsApiKey(parseGeminiApiKeys(settingsApiInput).join('\n'))}
                      className="min-h-[32px] px-3 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-95"
                    >
                      Ya, ganti
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmOverwriteApiKey(false)}
                      className="min-h-[32px] px-3 rounded border border-outline-variant font-label text-label-md hover:bg-surface-container"
                    >
                      Batal
                    </button>
                  </div>
                )}
                {confirmDeleteApiKey && (
                  <div role="alert" className="bg-warning-container text-on-warning-container rounded p-gutter-sm text-body-sm flex flex-wrap items-center gap-gutter-sm">
                    <span>Hapus semua {customApiKeyCount} kunci pribadi dari perangkat ini?</span>
                    <button
                      type="button"
                      onClick={handleResetSettingsApiKey}
                      className="min-h-[32px] px-3 rounded bg-error text-on-error font-label text-label-md hover:opacity-95"
                    >
                      Ya, hapus
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteApiKey(false)}
                      className="min-h-[32px] px-3 rounded border border-outline-variant font-label text-label-md hover:bg-surface-container"
                    >
                      Batal
                    </button>
                  </div>
                )}
              </form>
              <details className="accordion-details rounded border border-outline-variant bg-surface-container-low px-3 py-2 text-body-sm text-on-surface-variant">
                <summary className="cursor-pointer font-label text-label-sm text-on-surface select-none">
                  Cara mendapatkan kunci Google gratis (3 langkah mudah)
                </summary>
                <ol className="mt-2 list-decimal pl-5 flex flex-col gap-1">
                  <li>
                    Buka{' '}
                    <a
                      href="https://aistudio.google.com/apikeys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary font-medium underline"
                    >
                      aistudio.google.com/apikeys
                    </a>{' '}
                    lalu masuk dengan akun Google Bapak/Ibu (gratis).
                  </li>
                  <li>
                    Klik <strong>Get API key</strong> di menu sebelah kiri.
                  </li>
                  <li>
                    Klik <strong>Create API key</strong>, tekan tombol salin (copy), lalu tempelkan kodenya di kolom
                    atas dan klik <strong>Simpan API Key</strong>.
                  </li>
                </ol>
              </details>

              <div className="border-t border-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
                <form onSubmit={handleSaveSettingsGroqKey} className="flex flex-col gap-gutter-sm">
                  <label
                    htmlFor="settings-groq-api-key"
                    className="font-label text-label-md text-on-surface"
                  >
                    Kunci Groq (Opsional — boleh lebih dari satu)
                  </label>
                  <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1 text-body-sm text-on-surface-variant">
                    <p>
                      <strong className="text-on-surface">Untuk apa kunci ini?</strong> Kunci Groq{' '}
                      <strong className="text-on-surface">opsional</strong>, gunanya membantu mengubah suara
                      percakapan menjadi tulisan dengan cepat dan gratis. Boleh dikosongkan — aplikasi tetap berjalan
                      dengan bantuan bawaan. Kunci ini hanya tersimpan di perangkat Bapak/Ibu.
                    </p>
                  </div>
                  <div className="relative flex items-start">
                    <textarea
                      id="settings-groq-api-key"
                      rows={3}
                      value={settingsGroqInput}
                      onChange={(e) => setSettingsGroqInput(e.target.value)}
                      placeholder={'Tempel kunci Groq di sini (dimulai dengan gsk_), satu per baris...'}
                      autoComplete="off"
                      spellCheck={false}
                      style={{ WebkitTextSecurity: showSettingsGroqKey ? 'none' : 'disc' } as React.CSSProperties}
                      className="w-full min-h-[42px] pl-3 pr-11 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSettingsGroqKey(!showSettingsGroqKey)}
                      aria-label={showSettingsGroqKey ? 'Sembunyikan Groq API Key' : 'Tampilkan Groq API Key'}
                      className="absolute right-2 top-2 w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        {showSettingsGroqKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  <p className="text-body-sm text-on-surface-variant">
                    Boleh mengisi lebih dari satu kunci, satu per baris atau dipisahkan koma. Jika satu kunci ditolak
                    atau kuotanya habis, aplikasi otomatis pindah ke kunci berikutnya.
                    {parseGeminiApiKeys(settingsGroqInput).length > 1 &&
                      ` (${parseGeminiApiKeys(settingsGroqInput).length} kunci terdeteksi — kunci paling atas dipakai lebih dulu).`}
                  </p>
                  <div>
                    <button
                      type="submit"
                      className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        save
                      </span>
                      <span>Simpan Groq API Key</span>
                    </button>
                  </div>
                </form>
                {groqKeyFeedback && (
                  <div
                    role={groqKeyFeedback.type === 'error' ? 'alert' : 'status'}
                    className={
                      groqKeyFeedback.type === 'error'
                        ? 'bg-error-container text-on-error-container rounded p-gutter-sm text-body-sm'
                        : 'bg-success-container text-on-success-container rounded p-gutter-sm text-body-sm'
                    }
                  >
                    {groqKeyFeedback.text}
                  </div>
                )}
                <details className="accordion-details rounded border border-outline-variant bg-surface-container-low px-3 py-2 text-body-sm text-on-surface-variant">
                  <summary className="cursor-pointer font-label text-label-sm text-on-surface select-none">
                    Cara mendapatkan kunci Groq gratis (3 langkah mudah)
                  </summary>
                  <ol className="mt-2 list-decimal pl-5 flex flex-col gap-1">
                    <li>
                      Buka{' '}
                      <a
                        href="https://console.groq.com/keys"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary font-medium underline"
                      >
                        console.groq.com/keys
                      </a>{' '}
                      lalu masuk dengan akun Google (gratis, tanpa kartu kredit).
                    </li>
                    <li>
                      Klik <strong>Create API Key</strong>, lalu salin kode yang diawali{' '}
                      <code>gsk_</code>.
                    </li>
                    <li>
                      Tempelkan kode itu di kolom atas, lalu klik <strong>Simpan Groq API Key</strong>. Setelah itu,
                      suara percakapan akan langsung diubah menjadi tulisan.
                    </li>
                  </ol>
                </details>
              </div>

              <div className="border-t border-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
                <form onSubmit={handleSaveSettingsDeepgramKey} className="flex flex-col gap-gutter-sm">
                  <label
                    htmlFor="settings-deepgram-api-key"
                    className="font-label text-label-md text-on-surface"
                  >
                    Kunci Deepgram (Opsional — suara lebih akurat, boleh lebih dari satu)
                  </label>
                  <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1 text-body-sm text-on-surface-variant">
                    <p>
                      <strong className="text-on-surface">Untuk apa kunci ini?</strong> Kunci Deepgram{' '}
                      <strong className="text-on-surface">opsional</strong>, gunanya membuat tulisan dari suara lebih
                      akurat dan membedakan mana suara petugas, mana suara nasabah. Boleh dikosongkan — bila tidak
                      diisi atau ada masalah, aplikasi otomatis memakai bantuan bawaan Google. Kunci ini hanya
                      tersimpan di perangkat Bapak/Ibu.
                    </p>
                  </div>
                  <div className="relative flex items-start">
                    <textarea
                      id="settings-deepgram-api-key"
                      rows={3}
                      value={settingsDeepgramInput}
                      onChange={(e) => setSettingsDeepgramInput(e.target.value)}
                      placeholder={'Tempel kunci Deepgram di sini, satu per baris (atau pisahkan dengan koma)...'}
                      autoComplete="off"
                      spellCheck={false}
                      style={{ WebkitTextSecurity: showSettingsDeepgramKey ? 'none' : 'disc' } as React.CSSProperties}
                      className="w-full min-h-[42px] pl-3 pr-11 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSettingsDeepgramKey(!showSettingsDeepgramKey)}
                      aria-label={showSettingsDeepgramKey ? 'Sembunyikan Deepgram API Key' : 'Tampilkan Deepgram API Key'}
                      className="absolute right-2 top-2 w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        {showSettingsDeepgramKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  <p className="text-body-sm text-on-surface-variant">
                    Boleh mengisi lebih dari satu kunci, satu per baris atau dipisahkan koma. Jika satu kunci ditolak
                    atau kuotanya habis, aplikasi otomatis pindah ke kunci berikutnya.
                    {parseGeminiApiKeys(settingsDeepgramInput).length > 1 &&
                      ` (${parseGeminiApiKeys(settingsDeepgramInput).length} kunci terdeteksi — kunci paling atas dipakai lebih dulu).`}
                  </p>
                  <div>
                    <button
                      type="submit"
                      className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        save
                      </span>
                      <span>Simpan Deepgram API Key</span>
                    </button>
                  </div>
                </form>
                {deepgramKeyFeedback && (
                  <div role="status" className="bg-success-container text-on-success-container rounded p-gutter-sm text-body-sm">
                    {deepgramKeyFeedback}
                  </div>
                )}
                <details className="accordion-details rounded border border-outline-variant bg-surface-container-low px-3 py-2 text-body-sm text-on-surface-variant">
                  <summary className="cursor-pointer font-label text-label-sm text-on-surface select-none">
                    Cara mendapatkan kunci Deepgram gratis (3 langkah mudah)
                  </summary>
                  <ol className="mt-2 list-decimal pl-5 flex flex-col gap-1">
                    <li>
                      Buka{' '}
                      <a
                        href="https://console.deepgram.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary font-medium underline"
                      >
                        console.deepgram.com
                      </a>{' '}
                      lalu daftar atau masuk dengan akun Google (ada kredit awal gratis untuk mencoba).
                    </li>
                    <li>
                      Buka menu <strong>API Keys</strong>.
                    </li>
                    <li>
                      Klik <strong>Create a New API Key</strong>, salin kodenya, lalu tempelkan di kolom atas dan
                      klik <strong>Simpan Deepgram API Key</strong>.
                    </li>
                  </ol>
                </details>
              </div>

              <div className="border-t border-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
                <details className="accordion-details rounded-md border border-outline-variant bg-surface-container-low">
                  <summary className="cursor-pointer px-gutter-md py-3 font-label text-label-md text-on-surface select-none flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2">
                      <span className="material-symbols-outlined text-[18px] text-primary" aria-hidden="true">
                        hub
                      </span>
                      <span>Layanan AI Tambahan (Opsional)</span>
                    </span>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                        customEndpointSaved.enabled && customEndpointSaved.apiKey
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-surface-container text-on-surface-variant'
                      }`}
                    >
                      {customEndpointSaved.enabled && customEndpointSaved.apiKey ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </summary>
                  <div className="px-gutter-md pb-gutter-md pt-2 border-t border-outline-variant flex flex-col gap-gutter-sm">
                    <p className="text-body-sm text-on-surface-variant">
                      Pilihan ini <strong className="text-on-surface">opsional</strong> dan hanya tersimpan di
                      perangkat Bapak/Ibu. Jika tidak diaktifkan, aplikasi tetap berjalan normal memakai layanan bawaan.
                    </p>

                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={customEndpointDraft.enabled}
                        onChange={(e) => {
                          setCustomEndpointDraft((prev) => ({ ...prev, enabled: e.target.checked }));
                          setCustomEndpointFeedback(null);
                        }}
                        className="w-4 h-4 accent-primary"
                      />
                      <span className="font-label text-label-md text-on-surface">Aktifkan</span>
                    </label>

                    <div className="flex flex-col gap-1.5">
                      <span className="font-label text-label-sm text-on-surface">Pilih layanan cepat</span>
                      <div className="flex flex-wrap gap-2">
                        {(['openrouter', 'deepseek', '9router', 'custom'] as CustomEndpointPreset[]).map((presetKey) => {
                          const presetInfo = CUSTOM_ENDPOINT_PRESETS[presetKey];
                          const isSelected = customEndpointDraft.preset === presetKey;
                          return (
                            <button
                              key={presetKey}
                              type="button"
                              onClick={() => {
                                setCustomEndpointDraft((prev) => {
                                  if (prev.preset === presetKey) return prev;
                                  const nextPresets = {
                                    ...(prev.presets || {}),
                                    [prev.preset]: {
                                      baseUrl: prev.baseUrl,
                                      apiKey: prev.apiKey,
                                      model: prev.model,
                                    },
                                  };
                                  const target = nextPresets[presetKey];
                                  return {
                                    ...prev,
                                    preset: presetKey,
                                    baseUrl: target?.baseUrl ?? presetInfo.baseUrl,
                                    apiKey: target?.apiKey ?? '',
                                    model: target?.model ?? presetInfo.defaultModel,
                                    presets: nextPresets,
                                  };
                                });
                                setCustomEndpointFeedback(null);
                                setConfirmOverwriteCustomEndpoint(false);
                                setConfirmDeleteCustomEndpoint(false);
                              }}
                              className={`min-h-[36px] px-3 rounded border font-label text-label-sm transition-colors ${
                                isSelected
                                  ? 'bg-primary text-on-primary border-primary'
                                  : 'bg-surface-container-lowest text-on-surface border-outline-variant hover:bg-surface-container'
                              }`}
                            >
                              {presetKey === 'custom' ? 'Custom' : presetInfo.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="custom-endpoint-base-url"
                        className="font-label text-label-sm text-on-surface"
                      >
                        Base URL
                      </label>
                      <input
                        id="custom-endpoint-base-url"
                        type="text"
                        value={customEndpointDraft.baseUrl}
                        onChange={(e) => {
                          setCustomEndpointDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                          setCustomEndpointFeedback(null);
                        }}
                        placeholder="Contoh: https://openrouter.ai/api/v1"
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full min-h-[40px] px-3 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="custom-endpoint-api-key"
                        className="font-label text-label-sm text-on-surface"
                      >
                        API Key
                      </label>
                      <div className="relative flex items-center">
                        <input
                          id="custom-endpoint-api-key"
                          type={showCustomEndpointKey ? 'text' : 'password'}
                          value={customEndpointDraft.apiKey}
                          onChange={(e) => {
                            setCustomEndpointDraft((prev) => ({ ...prev, apiKey: e.target.value }));
                            setCustomEndpointFeedback(null);
                            setConfirmOverwriteCustomEndpoint(false);
                          }}
                          placeholder="Tempel kunci rahasia layanan di sini..."
                          autoComplete="new-password"
                          spellCheck={false}
                          className="w-full min-h-[40px] pl-3 pr-11 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCustomEndpointKey(!showCustomEndpointKey)}
                          aria-label={showCustomEndpointKey ? 'Sembunyikan API Key' : 'Tampilkan API Key'}
                          className="absolute right-2 w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                        >
                          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                            {showCustomEndpointKey ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="custom-endpoint-model"
                        className="font-label text-label-sm text-on-surface"
                      >
                        Nama Model
                      </label>
                      <input
                        id="custom-endpoint-model"
                        type="text"
                        value={customEndpointDraft.model}
                        onChange={(e) => {
                          setCustomEndpointDraft((prev) => ({ ...prev, model: e.target.value }));
                          setCustomEndpointFeedback(null);
                        }}
                        placeholder="Contoh: deepseek/deepseek-chat"
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full min-h-[40px] px-3 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono text-[13px] focus:outline-none focus:border-primary"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          const baseUrl = customEndpointDraft.baseUrl.trim();
                          const apiKey = customEndpointDraft.apiKey.trim();
                          const model = customEndpointDraft.model.trim();
                          const currentEntries = Array.isArray(customEndpointDraft.entries)
                            ? customEndpointDraft.entries
                            : [];
                          let nextEntries = [...currentEntries];
                          let message = '';
                          if (baseUrl && apiKey && model) {
                            const existingIdx = nextEntries.findIndex(
                              (e) =>
                                e.baseUrl.trim() === baseUrl &&
                                e.apiKey.trim() === apiKey &&
                                e.model.trim() === model
                            );
                            if (existingIdx >= 0) {
                              nextEntries[existingIdx] = {
                                ...nextEntries[existingIdx],
                                enabled: true,
                                preset: customEndpointDraft.preset,
                              };
                              message = `Endpoint #${existingIdx + 1} (${CUSTOM_ENDPOINT_PRESETS[customEndpointDraft.preset].label} / ${model}) diperbarui & aktif.`;
                            } else {
                              nextEntries.push({
                                id: `ep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                enabled: true,
                                preset: customEndpointDraft.preset,
                                baseUrl,
                                apiKey,
                                model,
                              });
                              message = `Berhasil ditumpuk ke daftar (#${nextEntries.length}: ${CUSTOM_ENDPOINT_PRESETS[customEndpointDraft.preset].label} / ${model}).`;
                            }
                          } else {
                            message = customEndpointDraft.enabled
                              ? 'Pengaturan disimpan.'
                              : 'Pengaturan disimpan dalam keadaan nonaktif.';
                          }
                          saveCustomEndpointConfig({
                            ...customEndpointDraft,
                            entries: nextEntries,
                          });
                          const nextSaved = loadCustomEndpointConfig();
                          setCustomEndpointSaved(nextSaved);
                          setCustomEndpointDraft(nextSaved);
                          setConfirmOverwriteCustomEndpoint(false);
                          setConfirmDeleteCustomEndpoint(false);
                          setCustomEndpointFeedback({
                            type: 'success',
                            text: message,
                          });
                        }}
                        className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                          add_circle
                        </span>
                        <span>Simpan / Tambah</span>
                      </button>

                      <button
                        type="button"
                        disabled={testingCustomEndpoint}
                        onClick={async () => {
                          if (
                            !customEndpointDraft.baseUrl.trim() ||
                            !customEndpointDraft.apiKey.trim() ||
                            !customEndpointDraft.model.trim()
                          ) {
                            setCustomEndpointFeedback({
                              type: 'error',
                              text: 'Mohon lengkapi Base URL, API Key, dan Nama Model sebelum mencoba koneksi.',
                            });
                            return;
                          }
                          setTestingCustomEndpoint(true);
                          setCustomEndpointFeedback(null);
                          try {
                            const result = await testConnection(customEndpointDraft);
                            if (result.ok) {
                              setCustomEndpointFeedback({
                                type: 'success',
                                text: `Koneksi berhasil terhubung (${Math.max(1, Math.round(result.latencyMs / 100) / 10)} detik).`,
                              });
                            } else {
                              const cleaned = maskSecret(result.message, customEndpointDraft.apiKey)
                                .replace(/custom_endpoint_[a-z0-9_]+:?\s*/gi, '')
                                .trim();
                              setCustomEndpointFeedback({
                                type: 'error',
                                text: `Belum bisa terhubung. Periksa kembali alamat layanan, kunci, atau nama model.${
                                  cleaned ? ` (${cleaned})` : ''
                                }`,
                              });
                            }
                          } finally {
                            setTestingCustomEndpoint(false);
                          }
                        }}
                        className="min-h-[40px] px-gutter-md rounded border border-outline bg-surface-container-lowest text-on-surface font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-surface-container disabled:opacity-60 transition-all"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                          {testingCustomEndpoint ? 'progress_activity' : 'wifi_tethering'}
                        </span>
                        <span>{testingCustomEndpoint ? 'Menguji...' : 'Tes Koneksi'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const hasExistingKey = Boolean(
                            customEndpointSaved.apiKey.trim() || customEndpointDraft.apiKey.trim()
                          );
                          if (hasExistingKey && !confirmDeleteCustomEndpoint) {
                            setConfirmDeleteCustomEndpoint(true);
                            setConfirmOverwriteCustomEndpoint(false);
                            return;
                          }
                          clearCustomEndpointConfig();
                          const cleared = { ...DEFAULT_CUSTOM_ENDPOINT_CONFIG };
                          setCustomEndpointSaved(cleared);
                          setCustomEndpointDraft(cleared);
                          setConfirmDeleteCustomEndpoint(false);
                          setConfirmOverwriteCustomEndpoint(false);
                          setCustomEndpointFeedback({
                            type: 'success',
                            text: 'Pengaturan dan kunci berhasil dihapus dari perangkat ini.',
                          });
                        }}
                        className="min-h-[40px] px-gutter-md rounded border border-error text-error font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-error-container transition-all"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                          delete
                        </span>
                        <span>Hapus</span>
                      </button>
                    </div>

                    {(customEndpointDraft.entries?.length ?? 0) > 0 && (
                      <div className="rounded border border-outline-variant bg-surface-container-lowest p-gutter-sm flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-label text-label-sm text-on-surface">
                            Daftar Tumpukan Endpoint ({customEndpointDraft.entries?.length ?? 0})
                          </span>
                          <span className="text-[11px] text-on-surface-variant">
                            Dicoba berurutan dari #1 ke bawah
                          </span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          {(customEndpointDraft.entries || []).map((entry, idx, arr) => {
                            const maskedKey =
                              entry.apiKey.length > 4
                                ? `••••${entry.apiKey.slice(-4)}`
                                : '••••';
                            const persistEntries = (nextEntries: typeof arr) => {
                              const nextConfig = {
                                ...customEndpointDraft,
                                entries: nextEntries,
                              };
                              saveCustomEndpointConfig(nextConfig);
                              const nextSaved = loadCustomEndpointConfig();
                              setCustomEndpointSaved(nextSaved);
                              setCustomEndpointDraft(nextSaved);
                            };
                            return (
                              <div
                                key={entry.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded border border-outline-variant/70 bg-surface px-2.5 py-2"
                              >
                                <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={entry.enabled !== false}
                                    onChange={(e) => {
                                      const next = arr.map((item) =>
                                        item.id === entry.id
                                          ? { ...item, enabled: e.target.checked }
                                          : item
                                      );
                                      persistEntries(next);
                                    }}
                                    className="w-4 h-4 accent-primary shrink-0"
                                  />
                                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-container text-on-surface shrink-0">
                                    #{idx + 1}
                                  </span>
                                  <span className="flex flex-col min-w-0">
                                    <span className="font-label text-label-sm text-on-surface truncate">
                                      {CUSTOM_ENDPOINT_PRESETS[entry.preset]?.label || entry.preset} ·{' '}
                                      <span className="font-mono text-[12px]">{entry.model}</span>
                                    </span>
                                    <span className="text-[11px] text-on-surface-variant font-mono truncate">
                                      {entry.baseUrl} · {maskedKey}
                                    </span>
                                  </span>
                                </label>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => {
                                      const next = [...arr];
                                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                      persistEntries(next);
                                    }}
                                    title="Naikkan prioritas"
                                    className="w-7 h-7 rounded border border-outline-variant inline-flex items-center justify-center text-on-surface hover:bg-surface-container disabled:opacity-40"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      arrow_upward
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === arr.length - 1}
                                    onClick={() => {
                                      const next = [...arr];
                                      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                      persistEntries(next);
                                    }}
                                    title="Turunkan prioritas"
                                    className="w-7 h-7 rounded border border-outline-variant inline-flex items-center justify-center text-on-surface hover:bg-surface-container disabled:opacity-40"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      arrow_downward
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next = arr.filter((item) => item.id !== entry.id);
                                      persistEntries(next);
                                      setCustomEndpointFeedback({
                                        type: 'success',
                                        text: `Endpoint ${CUSTOM_ENDPOINT_PRESETS[entry.preset]?.label || entry.preset} (${entry.model}) dihapus dari daftar.`,
                                      });
                                    }}
                                    title="Hapus dari daftar"
                                    className="w-7 h-7 rounded border border-error/50 inline-flex items-center justify-center text-error hover:bg-error-container"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      close
                                    </span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {confirmOverwriteCustomEndpoint && (
                      <div
                        role="alert"
                        className="rounded border border-warning bg-warning-container text-on-warning-container p-gutter-sm text-body-sm flex flex-col gap-2"
                      >
                        <span>
                          Sudah ada kunci yang tersimpan. Yakin ingin mengganti kunci lama dengan yang baru?
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              saveCustomEndpointConfig(customEndpointDraft);
                              const nextSaved = loadCustomEndpointConfig();
                              setCustomEndpointSaved(nextSaved);
                              setCustomEndpointDraft(nextSaved);
                              setConfirmOverwriteCustomEndpoint(false);
                              setCustomEndpointFeedback({
                                type: 'success',
                                text: 'Kunci baru berhasil disimpan di perangkat ini.',
                              });
                            }}
                            className="px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm"
                          >
                            Ya, Ganti
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmOverwriteCustomEndpoint(false)}
                            className="px-3 py-1.5 rounded border border-outline bg-surface-container-lowest text-on-surface font-label text-label-sm"
                          >
                            Batal
                          </button>
                        </div>
                      </div>
                    )}

                    {confirmDeleteCustomEndpoint && (
                      <div
                        role="alert"
                        className="rounded border border-error bg-error-container text-on-error-container p-gutter-sm text-body-sm flex flex-col gap-2"
                      >
                        <span>Yakin ingin menghapus kunci dan pengaturan layanan AI tambahan ini?</span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              clearCustomEndpointConfig();
                              const cleared = { ...DEFAULT_CUSTOM_ENDPOINT_CONFIG };
                              setCustomEndpointSaved(cleared);
                              setCustomEndpointDraft(cleared);
                              setConfirmDeleteCustomEndpoint(false);
                              setCustomEndpointFeedback({
                                type: 'success',
                                text: 'Pengaturan dan kunci berhasil dihapus dari perangkat ini.',
                              });
                            }}
                            className="px-3 py-1.5 rounded bg-error text-on-error font-label text-label-sm"
                          >
                            Ya, Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCustomEndpoint(false)}
                            className="px-3 py-1.5 rounded border border-outline bg-surface-container-lowest text-on-surface font-label text-label-sm"
                          >
                            Batal
                          </button>
                        </div>
                      </div>
                    )}

                    {customEndpointFeedback && (
                      <div
                        role={customEndpointFeedback.type === 'error' ? 'alert' : 'status'}
                        className={`rounded p-gutter-sm text-body-sm ${
                          customEndpointFeedback.type === 'error'
                            ? 'bg-error-container text-on-error-container'
                            : 'bg-success-container text-on-success-container'
                        }`}
                      >
                        {customEndpointFeedback.text}
                      </div>
                    )}
                  </div>
                </details>
              </div>

            </section>

            {/* Memori Belajar & Glosarium */}
            <section
              id="settings-learning-memory"
              aria-labelledby="learning-memory-title"
              className="scroll-mt-20 bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md"
            >
              <header className="flex items-center gap-gutter-sm">
                <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    psychology
                  </span>
                </div>
                <div>
                  <h3 id="learning-memory-title" className="font-headline text-headline-sm text-on-surface">
                    Ingatan Belajar &amp; Kata Khusus
                  </h3>
                  <p className="text-body-sm text-on-surface-variant">
                    Perbaikan dari auditor dan kata-kata khusus BRI yang sering salah dengar akan diingat aplikasi
                    untuk pemeriksaan berikutnya. Tersimpan hanya di perangkat ini.
                  </p>
                </div>
              </header>
              <p role="status" className="text-body-sm text-on-surface-variant">
                <strong className="text-on-surface">{correctionCount} perbaikan auditor</strong> tersimpan •{' '}
                <strong className="text-on-surface">{glossaryTerms.length} kata khusus</strong> tersimpan
              </p>
              {memoryFeedback && (
                <div role="status" className="bg-success-container text-on-success-container rounded p-gutter-sm text-body-sm">
                  {memoryFeedback}
                </div>
              )}
              {glossaryTerms.length > 0 ? (
                <ul aria-label="Daftar kata khusus" className="flex flex-wrap gap-1.5">
                  {glossaryTerms.map((term) => (
                    <li
                      key={term}
                      className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-[12px]"
                    >
                      <span>{term}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveGlossaryTerm(term)}
                        aria-label={`Hapus kata ${term} dari daftar kata khusus`}
                        className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-surface-container-lowest/60"
                      >
                        <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                          close
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-body-sm text-on-surface-variant">
                  Belum ada kata khusus. Silakan tambah, misalnya <strong className="text-on-surface">IKD</strong>{' '}
                  atau <strong className="text-on-surface">Qlola</strong> — kata yang sering salah dengar saat suara
                  diubah menjadi tulisan.
                </p>
              )}
              <form onSubmit={handleAddGlossaryTerm} aria-label="Tambah kata khusus" className="flex flex-col gap-1">
                <label htmlFor="glossary-new-term" className="font-label text-label-md text-on-surface">
                  Tulis kata baru di sini
                </label>
                <div className="flex gap-gutter-sm">
                  <input
                    id="glossary-new-term"
                    name="glossaryTerm"
                    type="text"
                    value={newGlossaryTerm}
                    onChange={(e) => setNewGlossaryTerm(e.target.value)}
                    maxLength={100}
                    placeholder="IKD, Qlola"
                    aria-describedby="glossary-new-term-help"
                    className="flex-1 min-w-0 min-h-[40px] px-3 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface focus:outline-none focus:border-primary"
                  />
                  <button
                    type="submit"
                    className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] shrink-0"
                  >
                    <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                      add
                    </span>
                    <span>Tambah</span>
                  </button>
                </div>
                <p id="glossary-new-term-help" className="text-body-sm text-on-surface-variant">
                  Untuk menambah beberapa kata sekaligus, pisahkan dengan koma.
                </p>
              </form>
              {confirmResetMemory ? (
                <div role="alert" className="bg-warning-container text-on-warning-container rounded p-gutter-sm text-body-sm flex flex-wrap items-center gap-gutter-sm">
                  <span>Hapus semua perbaikan auditor dan kata khusus dari perangkat ini?</span>
                  <button
                    type="button"
                    onClick={() => void handleResetLearningMemory()}
                    className="min-h-[32px] px-3 rounded bg-error text-on-error font-label text-label-md hover:opacity-95"
                  >
                    Ya, hapus semua
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetMemory(false)}
                    className="min-h-[32px] px-3 rounded border border-outline-variant font-label text-label-md hover:bg-surface-container"
                  >
                    Batal
                  </button>
                </div>
              ) : (
                <div>
                  <button
                    type="button"
                    onClick={() => setConfirmResetMemory(true)}
                    className="min-h-[40px] px-gutter-md rounded border border-error/40 bg-error-container/50 text-on-error-container font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-error-container active:scale-[0.98] transition-all"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      delete_outline
                    </span>
                    <span>Hapus Semua Ingatan</span>
                  </button>
                </div>
              )}
            </section>

            {/* Sinkron Otomatis HP & Laptop */}
            <section
              id="settings-auto-sync"
              aria-labelledby="auto-sync-title"
              className="scroll-mt-20 bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md"
            >
              <header className="flex flex-wrap items-start justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm">
                  <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      sync
                    </span>
                  </div>
                  <div>
                    <h3 id="auto-sync-title" className="font-headline text-headline-sm text-on-surface">
                      Sinkron Otomatis HP &amp; Laptop
                    </h3>
                    <p className="text-body-sm text-on-surface-variant">
                      Supaya kunci Google, catatan, riwayat, dan ingatan aplikasi sama di HP dan laptop. Cukup
                      hubungkan sekali, setelah itu semuanya berjalan sendiri.
                    </p>
                  </div>
                </div>
                {syncCode ? (
                  syncStatus === 'error' ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-error-container text-on-error-container font-label text-[11px]">
                      <span className="w-2 h-2 rounded-full bg-error" aria-hidden="true" />
                      Gagal menyinkron
                    </span>
                  ) : syncStatus === 'syncing' ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-[11px]">
                      <span className="w-2 h-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
                      Sedang menyinkron
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-success-container text-on-success-container font-label text-[11px]">
                      <span className="w-2 h-2 rounded-full bg-success" aria-hidden="true" />
                      Tersinkron otomatis
                    </span>
                  )
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-warning-container text-on-warning-container font-label text-[11px]">
                    <span className="w-2 h-2 rounded-full bg-warning" aria-hidden="true" />
                    Belum terhubung
                  </span>
                )}
              </header>

              {syncMessage && (
                <div
                  role="status"
                  className={`rounded p-gutter-sm text-body-sm ${
                    syncStatus === 'error'
                      ? 'bg-error-container text-on-error-container'
                      : 'bg-surface-container-low border border-outline-variant text-on-surface-variant'
                  }`}
                >
                  {syncMessage}
                </div>
              )}

              {!syncCode ? (
                <div className="flex flex-col gap-gutter-md">
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCreateSyncCode()}
                      className="self-start min-h-[44px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        add_link
                      </span>
                      <span>Buat Kode Sinkron Baru</span>
                    </button>
                    <p className="text-body-sm text-on-surface-variant">
                      Pilih ini di perangkat pertama. Kode yang muncul nanti dimasukkan di perangkat kedua.
                    </p>
                  </div>

                  <form onSubmit={(e) => void handleConnectSyncCode(e)} className="flex flex-col gap-1">
                    <label htmlFor="sync-code-input" className="font-label text-label-md text-on-surface">
                      Masukkan Kode Sinkron dari Perangkat Lain
                    </label>
                    <div className="flex flex-col sm:flex-row gap-gutter-sm">
                      <input
                        id="sync-code-input"
                        name="syncCode"
                        type="text"
                        value={syncInput}
                        onChange={(e) => setSyncInput(e.target.value)}
                        placeholder="BRI-ABCD-EFGH-JKLM"
                        autoComplete="off"
                        spellCheck={false}
                        aria-describedby="sync-code-help"
                        className="flex-1 min-w-0 min-h-[40px] px-3 py-2 rounded border border-outline bg-surface-container-lowest text-body-md text-on-surface font-mono uppercase tracking-wider focus:outline-none focus:border-primary"
                      />
                      <button
                        type="submit"
                        className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] shrink-0"
                      >
                        <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                          link
                        </span>
                        <span>Hubungkan</span>
                      </button>
                    </div>
                    <p id="sync-code-help" className="text-body-sm text-on-surface-variant">
                      Salin kode dari menu Pengaturan di perangkat yang sudah terhubung. Kode ini seperti kunci rumah:
                      jangan dibagikan ke orang lain.
                    </p>
                  </form>

                  <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md text-body-sm text-on-surface-variant">
                    Data yang dikirim disamarkan lebih dulu, jadi hanya perangkat yang memakai kode sama yang bisa
                    membukanya. Server hanya menyimpan bentuk samarannya.
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-gutter-md">
                  <p role="status" className="text-body-sm text-on-surface-variant">
                    {localSyncUpdatedAt > 0
                      ? `Terakhir tersinkron: ${new Date(localSyncUpdatedAt).toLocaleString('id-ID')}`
                      : 'Belum pernah tersinkron. Tekan "Sinkronkan Sekarang" untuk mengirim data pertama kali.'}
                  </p>

                  <div className="flex flex-wrap gap-gutter-sm">
                    <button
                      type="button"
                      onClick={openSyncPairingModal}
                      className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        qr_code_2
                      </span>
                      <span>Tampilkan QR / Kode</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSyncNow()}
                      disabled={syncStatus === 'syncing'}
                      className="min-h-[40px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all disabled:opacity-60"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        sync
                      </span>
                      <span>Sinkronkan Sekarang</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectSync}
                      className="min-h-[40px] px-gutter-md rounded border border-error/40 bg-error-container/50 text-on-error-container font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-error-container active:scale-[0.98] transition-all"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        link_off
                      </span>
                      <span>Putuskan Sinkron</span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Kartu 2: Panduan Singkat & Manajemen Penyimpanan */}
            <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md">
              <header className="flex items-center gap-gutter-sm">
                <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    storage
                  </span>
                </div>
                <div>
                  <h3 className="font-headline text-headline-sm text-on-surface">
                    Panduan Singkat &amp; Simpanan di Perangkat
                  </h3>
                  <p className="text-body-sm text-on-surface-variant">
                    Cara pakai singkat dan cara membersihkan aplikasi di perangkat ini
                  </p>
                </div>
              </header>

              {/* Accordion Panduan Singkat */}
              <div className="border border-outline-variant rounded-md overflow-hidden">
                <button
                  type="button"
                  aria-expanded={shortGuideOpen}
                  aria-controls="short-guide-panel"
                  onClick={() => setShortGuideOpen(!shortGuideOpen)}
                  className="w-full min-h-[44px] px-gutter-md py-gutter-sm bg-surface-container-low hover:bg-surface-container flex items-center justify-between gap-2 text-left"
                >
                  <span className="font-label text-label-md text-on-surface inline-flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[18px] text-primary" aria-hidden="true">
                      menu_book
                    </span>
                    <span>Panduan Singkat (4 Langkah Mudah)</span>
                  </span>
                  <span className="material-symbols-outlined accordion-chevron text-[20px] text-on-surface-variant" aria-hidden="true">
                    expand_more
                  </span>
                </button>

                <div
                  id="short-guide-panel"
                  className="accordion-panel"
                  data-open={shortGuideOpen}
                  inert={!shortGuideOpen}
                >
                  <div>
                  <div className="p-gutter-md bg-surface-container-lowest border-t border-outline-variant flex flex-col gap-2 text-body-sm text-on-surface-variant">
                    <p>
                      <strong className="text-on-surface">1. Siapkan kunci Google pribadi:</strong> Ambil kunci gratis
                      dari{' '}
                      <a
                        href="https://aistudio.google.com/apikeys"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline"
                      >
                        aistudio.google.com/apikeys
                      </a>{' '}
                      (atau klik <strong>Get API key</strong> lalu <strong>Create API key</strong> di Google AI
                      Studio), lalu simpan di halaman awal atau di menu <strong>Pengaturan</strong>.
                    </p>
                    <p>
                      <strong className="text-on-surface">2. Unggah file skrip:</strong> Masukkan file panduan minggu
                      ini — Excel (<code>.xlsx</code>/<code>.xls</code>), PDF, Word (<code>.docx</code>), atau foto
                      checklist — di tab Evaluasi.
                    </p>
                    <p>
                      <strong className="text-on-surface">3. Unggah atau rekam video:</strong> Pilih sampai 5 video
                      peserta (atau rekam langsung tab Dashboard BRI di laptop), lalu klik{' '}
                      <strong>Mulai Evaluasi Video</strong>.
                    </p>
                    <p>
                      <strong className="text-on-surface">4. Periksa hasil dan salin ke WhatsApp:</strong> Buka tab
                      hasil tiap video (<code>Video 1</code>–<code>Video 5</code>), lalu klik{' '}
                      <strong>Salin WhatsApp</strong>.
                    </p>
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setGuideModalOpen(true)}
                        className="text-primary font-label text-label-md hover:underline inline-flex items-center gap-1"
                      >
                        <span>Lihat Panduan Fitur Lengkap</span>
                        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                          open_in_new
                        </span>
                      </button>
                    </div>
                  </div>
                  </div>
                </div>
              </div>

              {cacheClearedMsg && (
                <div role="status" className="bg-success-container text-on-success-container rounded p-gutter-sm text-body-sm">
                  {cacheClearedMsg}
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm pt-1">
                <div className="text-body-sm text-on-surface-variant">
                  Tersimpan di perangkat ini: <strong className="text-on-surface">{guides.length} panduan</strong> •{' '}
                  <strong className="text-on-surface">{history.length} riwayat</strong>
                </div>
                <button
                  type="button"
                  disabled={isEvaluating}
                  onClick={() => setConfirmCacheResetOpen(true)}
                  className="min-h-[42px] px-gutter-md rounded border border-error/40 bg-error-container/50 text-on-error-container font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-error-container active:scale-[0.98] transition-all disabled:opacity-40"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    cleaning_services
                  </span>
                  <span>Bersihkan Aplikasi (Hapus Simpanan)</span>
                </button>
              </div>
            </section>

            {/* Kartu 3: Riwayat Update Aplikasi (Changelog) */}
            <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md">
              <header className="flex items-center gap-gutter-sm">
                <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    new_releases
                  </span>
                </div>
                <div>
                  <h3 className="font-headline text-headline-sm text-on-surface">
                    Catatan Pembaruan Aplikasi
                  </h3>
                  <p className="text-body-sm text-on-surface-variant">
                    Catatan perubahan dan peningkatan aplikasi Evaluator Roleplay BRI
                  </p>
                </div>
              </header>

              <div className="flex flex-col gap-gutter-sm">
                {/* v1.8.5: entri terbaru di paling atas CHANGELOG_DATA (src/lib/changelog.ts), ditampilkan di sini. */}
                {(showAllChangelog ? CHANGELOG_DATA : CHANGELOG_DATA.slice(0, 1)).map((entry) => (
                  <article
                    key={entry.version}
                    className={
                      entry.isLatest
                        ? 'bg-primary-container/40 border border-primary/25 rounded-md p-gutter-md flex flex-col gap-1 overflow-x-hidden break-words [overflow-wrap:anywhere]'
                        : 'bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1 overflow-x-hidden break-words [overflow-wrap:anywhere]'
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4
                        className={`font-label text-label-md ${
                          entry.isLatest ? 'text-primary' : 'text-on-surface'
                        }`}
                      >
                        {entry.title}
                      </h4>
                      {entry.isLatest && (
                        <span className="px-2 py-0.5 rounded-full bg-primary text-on-primary font-label text-[10px] shrink-0">
                          Aktif
                        </span>
                      )}
                    </div>
                    <p className="text-body-sm text-on-surface-variant leading-relaxed overflow-x-hidden break-words [overflow-wrap:anywhere]">{entry.summary}</p>
                  </article>
                ))}

                {CHANGELOG_DATA.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setShowAllChangelog((prev) => !prev)}
                    aria-expanded={showAllChangelog}
                    className="self-start min-h-[36px] px-3 rounded border border-outline-variant bg-surface-container-low hover:bg-surface-container text-primary font-label text-label-md inline-flex items-center gap-1.5 transition-colors"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      {showAllChangelog ? 'expand_less' : 'expand_more'}
                    </span>
                    <span>
                      {showAllChangelog
                        ? 'Sembunyikan versi sebelumnya'
                        : `Lihat ${CHANGELOG_DATA.length - 1} versi sebelumnya`}
                    </span>
                  </button>
                )}
              </div>
            </section>

            {/* Kartu 4: Tentang Aplikasi & Pusat Bantuan (QA / Support) */}
            <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-4 sm:p-gutter-lg flex flex-col gap-gutter-md">
              <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm">
                  <div className="w-9 h-9 rounded-full bg-success-container text-success flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      support_agent
                    </span>
                  </div>
                  <div>
                    <h3 className="font-headline text-headline-sm text-on-surface">
                      Tentang Aplikasi &amp; Pusat Bantuan (QA / Support)
                    </h3>
                    <p className="text-body-sm text-on-surface-variant">
                      Evaluator Roleplay Layanan Nasabah BRI
                    </p>
                  </div>
                </div>
                <span className="px-gutter-sm py-1 rounded-full bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface">
                  Version {CURRENT_APP_VERSION} (Stable)
                </span>
              </header>

              <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">QA &amp; Developer Support</span>
                <p className="font-headline text-headline-sm text-on-surface">Fatar Dhani Muhasibi</p>
                <p className="font-mono text-mono-md text-primary">0895329689737</p>
                <p className="text-body-sm text-on-surface-variant">
                  Jam aktif: Senin–Jumat 16.00–21.00 • Sabtu–Minggu 06.00–22.00
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-gutter-sm">
                <a
                  href="https://wa.me/62895329689737?text=Halo%20Fatar%2C%20saya%20ingin%20bertanya%20atau%20melaporkan%20kendala%20terkait%20aplikasi%20Evaluator%20Roleplay%20BRI."
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full sm:flex-1 min-h-[46px] px-gutter-md rounded bg-success text-on-success font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                >
                  <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                    chat
                  </span>
                  <span>Hubungi QA via WhatsApp</span>
                </a>

                <button
                  type="button"
                  onClick={handleCopySupportPhone}
                  className="w-full sm:w-auto min-h-[46px] px-gutter-md rounded border border-outline-variant bg-surface-container-lowest text-on-surface font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:bg-surface-container active:scale-[0.98] transition-all"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    {phoneCopiedToast ? 'check' : 'content_copy'}
                  </span>
                  <span>{phoneCopiedToast ? 'Nomor berhasil disalin' : 'Salin Nomor Telepon'}</span>
                </button>
              </div>
            </section>
          </div>
        </motion.div>
      </main>

      {/* Bottom Navigation Bar (Fixed Bottom Mobile-First) */}
      <nav
        aria-label="Navigasi bawah aplikasi"
        className="fixed bottom-0 left-0 right-0 z-40 bg-surface-container-lowest/95 backdrop-blur border-t border-outline-variant shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
      >
        <div className="max-w-md mx-auto grid grid-cols-2 px-4 py-1.5">
          <button
            type="button"
            onClick={() => setActiveBottomTab('evaluasi')}
            aria-current={activeBottomTab === 'evaluasi' ? 'page' : undefined}
            className="flex flex-col items-center justify-center gap-0.5 py-1 group"
          >
            <span
              className={`relative inline-flex items-center justify-center px-5 py-1 rounded-full transition-all duration-state-change ${
                activeBottomTab === 'evaluasi'
                  ? 'text-on-primary shadow-xs'
                  : 'text-on-surface-variant group-hover:bg-surface-container'
              }`}
            >
              {activeBottomTab === 'evaluasi' && (
                <motion.span
                  layoutId="bottom-nav-indicator"
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="absolute inset-0 rounded-full bg-primary"
                  aria-hidden="true"
                />
              )}
              <span className="material-symbols-outlined text-[20px] relative" aria-hidden="true">
                assignment
              </span>
            </span>
            <span
              className={`font-label text-[11px] transition-colors ${
                activeBottomTab === 'evaluasi' ? 'text-primary font-semibold' : 'text-on-surface-variant'
              }`}
            >
              Evaluasi
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveBottomTab('settings')}
            aria-current={activeBottomTab === 'settings' ? 'page' : undefined}
            className="flex flex-col items-center justify-center gap-0.5 py-1 group"
          >
            <span
              className={`relative inline-flex items-center justify-center px-5 py-1 rounded-full transition-all duration-state-change ${
                activeBottomTab === 'settings'
                  ? 'text-on-primary shadow-xs'
                  : 'text-on-surface-variant group-hover:bg-surface-container'
              }`}
            >
              {activeBottomTab === 'settings' && (
                <motion.span
                  layoutId="bottom-nav-indicator"
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="absolute inset-0 rounded-full bg-primary"
                  aria-hidden="true"
                />
              )}
              <span className="material-symbols-outlined text-[20px] relative" aria-hidden="true">
                settings
              </span>
            </span>
            <span
              className={`font-label text-[11px] transition-colors ${
                activeBottomTab === 'settings' ? 'text-primary font-semibold' : 'text-on-surface-variant'
              }`}
            >
              Settings
            </span>
          </button>
        </div>
      </nav>

      {/* Dialog Konfirmasi Hapus Cache / Reset State Lokal */}
      {confirmCacheResetOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-cache-title"
          onClick={() => setConfirmCacheResetOpen(false)}
          className="fixed inset-0 z-[60] bg-on-surface/50 flex items-center justify-center p-gutter-lg"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-surface-container-lowest border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <header className="flex items-start gap-gutter-sm">
              <div className="w-10 h-10 rounded-full bg-error-container text-error flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                  warning
                </span>
              </div>
              <div>
                <h3 id="confirm-cache-title" className="font-headline text-headline-sm text-on-surface">
                  Bersihkan Aplikasi?
                </h3>
                <p className="text-body-sm text-on-surface-variant mt-1">
                  Semua panduan yang tersimpan, antrean video, dan riwayat pemeriksaan di perangkat ini akan dihapus.
                  Pengaturan pengingat tetap aman.
                </p>
              </div>
            </header>
            <footer className="flex items-center justify-end gap-gutter-sm">
              <button
                type="button"
                onClick={() => setConfirmCacheResetOpen(false)}
                className="min-h-[40px] px-gutter-md rounded border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmClearLocalCache}
                className="min-h-[40px] px-gutter-md rounded bg-error text-on-error font-label text-label-md hover:opacity-95"
              >
                Ya, bersihkan
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Pop-up Modal "What's New" (Muncul 1x Per Versi Baru) */}
      {whatsNewModalOpen && CHANGELOG_DATA[0] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="whats-new-title"
          onClick={handleDismissWhatsNew}
          className="fixed inset-0 z-[70] bg-on-surface/60 flex items-center justify-center p-3 sm:p-gutter-lg"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[85vh] overflow-x-hidden break-words [overflow-wrap:anywhere] bg-surface-container-lowest border border-outline-variant rounded-lg p-4 sm:p-gutter-lg flex flex-col gap-gutter-md shadow-2xl"
          >
            <header className="flex items-start justify-between gap-gutter-sm">
              <div className="flex flex-col gap-1.5">
                <span className="self-start inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary text-on-primary font-mono text-[11px] font-semibold">
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    auto_awesome
                  </span>
                  <span>UPDATE BARU • v{CURRENT_APP_VERSION}</span>
                </span>
                <h2 id="whats-new-title" className="font-headline text-headline-md text-on-surface">
                  Apa yang Baru di Aplikasi?
                </h2>
                <p className="text-body-sm text-on-surface-variant">
                  {CHANGELOG_DATA[0].title}
                </p>
              </div>
              <button
                type="button"
                onClick={handleDismissWhatsNew}
                aria-label="Tutup info update"
                className="w-9 h-9 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </header>

            <div className="flex flex-col gap-gutter-sm overflow-y-auto overflow-x-hidden break-words [overflow-wrap:anywhere] pr-1">
              <p className="text-body-sm text-on-surface-variant leading-relaxed">
                {CHANGELOG_DATA[0].summary}
              </p>
              <ul className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-2 overflow-x-hidden break-words [overflow-wrap:anywhere]">
                {CHANGELOG_DATA[0].highlights.map((point, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-body-sm text-on-surface">
                    <span
                      className="material-symbols-outlined text-[17px] text-success shrink-0 mt-0.5"
                      aria-hidden="true"
                    >
                      check_circle
                    </span>
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            <footer className="pt-gutter-xs">
              <button
                type="button"
                onClick={handleDismissWhatsNew}
                className="w-full min-h-[46px] px-gutter-lg rounded bg-primary text-on-primary font-label text-label-lg inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.99] transition-all"
              >
                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                  thumb_up
                </span>
                <span>Siap, Mengerti!</span>
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal Riwayat Evaluasi */}
      <AnimatePresence initial={false}>
      {historyDrawerOpen && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-modal-title"
          onClick={() => setHistoryDrawerOpen(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="fixed inset-0 z-50 bg-on-surface/50 flex items-center justify-center p-gutter-lg"
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="w-full max-w-md max-h-[85vh] bg-surface-container-lowest border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <header className="flex items-center justify-between">
              <h2 id="history-modal-title" className="font-headline text-headline-md text-on-surface">
                Riwayat Evaluasi ({history.length})
              </h2>
              <button
                type="button"
                onClick={() => setHistoryDrawerOpen(false)}
                aria-label="Tutup riwayat"
                className="w-10 h-10 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </header>

            {history.length === 0 ? (
              <div className="bg-surface-container-low border border-dashed border-outline-variant rounded p-gutter-lg text-center">
                <p className="text-body-md text-on-surface-variant">Belum ada riwayat evaluasi.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-gutter-sm overflow-y-auto pr-1">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="w-full bg-surface-container-low border border-outline-variant rounded flex items-center justify-between gap-gutter-xs hover:bg-surface-container transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setStandaloneResult(item);
                        setResultTab('summary');
                        setMainTab('result');
                        setHistoryDrawerOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left p-gutter-md flex items-center justify-between gap-gutter-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-label text-label-lg text-on-surface truncate">{item.participantName}</p>
                        <p className="text-body-sm text-on-surface-variant truncate">
                          {item.videoName} • {item.createdAt}
                        </p>
                      </div>
                      <span className="material-symbols-outlined text-[20px] text-on-surface-variant shrink-0" aria-hidden="true">
                        chevron_right
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => persistHistory(history.filter((h) => h.id !== item.id))}
                      aria-label={`Hapus riwayat ${item.participantName}`}
                      className="w-9 h-9 mr-2 rounded flex items-center justify-center text-on-surface-variant hover:text-error hover:bg-error-container/50 shrink-0"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        delete
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {history.length > 0 && (
              <footer className="flex justify-end pt-gutter-xs border-t border-outline-variant">
                <button
                  type="button"
                  onClick={() => persistHistory([])}
                  className="min-h-[40px] px-gutter-md rounded text-error font-label text-label-md hover:bg-error-container/50"
                >
                  Hapus Semua Riwayat
                </button>
              </footer>
            )}
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>

      {/* Modal Panduan Penggunaan Fitur */}
      <AnimatePresence initial={false}>
      {guideModalOpen && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="guide-modal-title"
          onClick={() => setGuideModalOpen(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="fixed inset-0 z-50 bg-on-surface/50 flex items-center justify-center p-gutter-lg"
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="w-full max-w-2xl max-h-[85vh] bg-surface-container-lowest border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <header className="flex items-start justify-between gap-gutter-sm border-b border-outline-variant pb-gutter-sm">
              <div className="flex items-center gap-gutter-sm">
                <div className="w-9 h-9 rounded-full bg-primary-container text-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    menu_book
                  </span>
                </div>
                <div>
                  <h2 id="guide-modal-title" className="font-headline text-headline-md text-on-surface">
                    Panduan Fitur Aplikasi
                  </h2>
                  <p className="text-body-sm text-on-surface-variant">
                    Penjelasan singkat dan hangat untuk tiap menu dan tombol — ikuti saja langkahnya satu per satu
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideModalOpen(false)}
                aria-label="Tutup panduan"
                className="w-10 h-10 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </header>

            <div className="flex flex-col gap-gutter-sm overflow-y-auto pr-1 text-body-sm">
              {[
                {
                  icon: 'key',
                  title: '1. Siapkan kunci Google pribadi (satu orang, satu kunci)',
                  desc: 'Langkahnya: 1) Buka aistudio.google.com/apikeys. 2) Masuk dengan akun Gmail pribadi Bapak/Ibu. 3) Klik “Get API key”, lalu klik “Create API key” dan salin kodenya. 4) Tempelkan di halaman awal, atau di menu Pengaturan pada bagian Kunci Google. Dengan begitu, kuota pemeriksaan tidak berebut dengan orang lain.',
                },
                {
                  icon: 'upload_file',
                  title: '2. Masukkan panduan roleplay minggu ini',
                  desc: 'Di sinilah Bapak/Ibu memasukkan file skrip atau aturan resmi sebagai pegangan penilaian. Klik tombol “+ Tambah File”, atau seret file dari folder ke kotak ini. File yang sama tidak bisa dimasukkan dua kali, dan daftar panduan otomatis dibersihkan setiap hari Senin untuk minggu yang baru.',
                },
                {
                  icon: 'smart_toy',
                  title: '3. Biarkan pilihan penilai pada Auto',
                  desc: 'Cukup biarkan pada pilihan Auto — aplikasi akan memilih penilai yang paling cocok dengan panjang video (video pendek, sedang, atau panjang). Bila kuota sedang penuh, aplikasi menunggu sebentar atau pindah ke penilai cadangan dengan sendirinya. Bapak/Ibu juga boleh memilih sendiri bila ingin.',
                },
                {
                  icon: 'video_file',
                  title: '4. Masukkan video (boleh sampai 5) atau rekam dari laptop',
                  desc: 'Klik kotak unggah untuk memilih, atau seret sampai 5 video sekaligus ke kotak itu. Di laptop, tombol “Rekam Layar / Tab Browser” bisa merekam langsung tab Dashboard BRI tanpa mengunduh dulu — jangan lupa centang “Bagikan audio tab” supaya suaranya ikut terekam. Video diperiksa satu per satu dengan jeda sebentar agar stabil.',
                },
                {
                  icon: 'graphic_eq',
                  title: '5. Suara peserta difokuskan secara otomatis',
                  desc: 'Aplikasi otomatis menjernihkan suara percakapan petugas dan nasabah, mengabaikan suara adzan, pengeras suara masjid, dan keramaian dari luar. Ucapan juga dicocokkan dengan gerak bibir peserta, jadi pemeriksaannya lebih tepat.',
                },
                {
                  icon: 'stop_circle',
                  title: '6. Bila salah video, hentikan saja',
                  desc: 'Bila video yang masuk ternyata keliru saat pemeriksaan berjalan, klik tombol “Hentikan” untuk membatalkan. Bila isi video tidak nyambung dengan skrip yang diunggah, aplikasi akan memberi peringatan dengan sendirinya.',
                },
                {
                  icon: 'chat',
                  title: '7. Hasil tiap video tersimpan rapi, tinggal salin ke WhatsApp',
                  desc: 'Setiap video punya tab hasilnya sendiri (Video 1 sampai Video 5) supaya tidak tertukar. Bila sudah ada 2 video atau lebih yang selesai, ada tombol “Salin Semua Ringkasan WA” untuk menyalin semuanya sekaligus ke grup.',
                },
                {
                  icon: 'install_mobile',
                  title: '8. Menu Pengaturan dan pengingat hari Minggu',
                  desc: 'Ketuk menu Pengaturan di bilah bawah untuk mengatur kunci Google, menghidupkan pengingat mingguan (setiap Minggu pukul 21.00 WIB, sebelum panduan minggu lama dibersihkan), melihat catatan pembaruan, atau membersihkan simpanan di perangkat. Di HP, aplikasi bisa dipasang di layar utama lewat pilihan “Tambahkan ke Layar Utama” (Add to Home Screen).',
                },
                {
                  icon: 'support_agent',
                  title: '9. Riwayat dan bantuan bila menemui kendala',
                  desc: 'Riwayat menyimpan 10 pemeriksaan terakhir di perangkat ini. Bila ada kendala atau pertanyaan, silakan hubungi nomor 0895329689737 (Fatar Dhani Muhasibi) lewat WhatsApp (Senin–Jumat pukul 16.00–21.00, Sabtu–Minggu pukul 06.00–22.00), atau lewat tombol bantuan di menu Pengaturan.',
                },
              ].map((item) => (
                <div
                  key={item.title}
                  className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex items-start gap-gutter-sm"
                >
                  <span className="material-symbols-outlined text-[20px] text-primary shrink-0 mt-0.5" aria-hidden="true">
                    {item.icon}
                  </span>
                  <div className="flex flex-col gap-0.5">
                    <h3 className="font-label text-label-md text-on-surface">{item.title}</h3>
                    <p className="text-body-sm text-on-surface-variant leading-relaxed">{item.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            <footer className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-outline-variant">
              <a
                href="https://wa.me/62895329689737"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] px-gutter-md rounded bg-success-container text-on-success-container font-label text-[12px] sm:text-label-md inline-flex items-center justify-center gap-gutter-xs hover:opacity-90 text-center"
              >
                <span className="material-symbols-outlined text-[18px] shrink-0" aria-hidden="true">
                  chat
                </span>
                <span>Q&amp;A: 0895329689737 (Fatar Dhani Muhasibi)</span>
              </a>
              <button
                type="button"
                onClick={() => setGuideModalOpen(false)}
                className="min-h-[42px] px-gutter-lg rounded bg-primary text-on-primary font-label text-label-md hover:opacity-95"
              >
                Mengerti
              </button>
            </footer>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>

      {/* Pop-up Peringatan: Video Tidak Nyambung / Tidak Ada dalam Skrip */}
      {mismatchReason && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="mismatch-modal-title"
          onClick={() => setMismatchReason(null)}
          className="fixed inset-0 z-[60] bg-on-surface/60 flex items-center justify-center p-gutter-lg"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-surface-container-lowest border-2 border-error/40 rounded-lg p-gutter-lg flex flex-col gap-gutter-md shadow-2xl"
          >
            <header className="flex items-start gap-gutter-md">
              <div className="w-11 h-11 rounded-full bg-error-container text-error flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[24px]" aria-hidden="true">
                  warning
                </span>
              </div>
              <div className="flex-1 min-w-0">
                <h2 id="mismatch-modal-title" className="font-headline text-headline-md text-error">
                  Video Tidak Sesuai Skrip
                </h2>
                <p className="text-body-sm text-on-surface-variant mt-0.5">
                  Video tidak nyambung atau skenario tidak ditemukan dalam file panduan minggu ini.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMismatchReason(null)}
                aria-label="Tutup peringatan"
                className="w-9 h-9 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </header>

            <div className="bg-error-container/40 border border-error/20 rounded-md p-gutter-md text-body-md text-on-surface whitespace-pre-wrap break-words">
              {mismatchReason}
            </div>

            <footer className="flex flex-wrap items-center justify-end gap-gutter-sm pt-gutter-xs">
              <button
                type="button"
                onClick={() => setMismatchReason(null)}
                className="min-h-[44px] px-gutter-lg rounded border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() => {
                  setMismatchReason(null);
                  setMainTab('input');
                }}
                className="min-h-[44px] px-gutter-lg rounded bg-error text-on-error font-label text-label-md inline-flex items-center gap-gutter-xs hover:opacity-95"
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  swap_horiz
                </span>
                <span>Kembali &amp; Ganti Video</span>
              </button>
            </footer>
          </div>
        </div>
      )}
      {/* Pop-up Pairing Sinkron — QR berlaku 5 menit, tertutup otomatis saat perangkat lain terhubung */}
      {syncPairingModalOpen && syncCode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sync-pairing-title"
          onClick={closeSyncPairingModal}
          className="fixed inset-0 z-[70] bg-on-surface/60 flex items-center justify-center p-3 sm:p-gutter-lg"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-surface-container-lowest border border-outline-variant rounded-lg p-4 sm:p-gutter-lg flex flex-col gap-gutter-md shadow-2xl"
          >
            <header className="flex items-start justify-between gap-gutter-sm">
              <div>
                <h2 id="sync-pairing-title" className="font-headline text-headline-md text-on-surface">
                  Hubungkan Perangkat Lain
                </h2>
                <p className="text-body-sm text-on-surface-variant mt-0.5">
                  Pindai kode QR ini dengan kamera HP, atau salin kode/link di bawah.
                </p>
              </div>
              <button
                type="button"
                onClick={closeSyncPairingModal}
                aria-label="Tutup pop-up sinkron"
                className="w-9 h-9 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </header>

            {syncPairingClaimDetected ? (
              <div className="flex flex-col items-center gap-gutter-sm py-gutter-lg text-center" role="status">
                <span className="material-symbols-outlined text-[36px] text-primary animate-spin" aria-hidden="true">
                  sync
                </span>
                <p className="text-body-md text-on-surface font-medium">Perangkat lain terdeteksi! Menyambungkan...</p>
              </div>
            ) : syncPairingExpired ? (
              <div className="flex flex-col gap-gutter-md">
                <p
                  role="alert"
                  className="rounded bg-error-container text-on-error-container p-gutter-md text-body-md text-center"
                >
                  QR sudah kedaluwarsa setelah 5 menit
                </p>
                <p className="text-body-sm text-on-surface-variant text-center">
                  QR dan link terakhir sudah disembunyikan dan tidak bisa dipakai lagi. Buat QR baru untuk melanjutkan.
                </p>
                <button
                  type="button"
                  onClick={openSyncPairingModal}
                  className="self-center min-h-[44px] px-gutter-lg rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    refresh
                  </span>
                  <span>Buat Ulang QR</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-gutter-md">
                <p role="status" className="text-body-sm text-on-surface-variant text-center">
                  Sisa waktu QR:{' '}
                  <span className="font-mono font-semibold text-on-surface" aria-label={`Sisa waktu ${syncPairingCountdown}`}>
                    {syncPairingCountdown}
                  </span>
                </p>

                <div className="flex flex-col items-center gap-gutter-sm">
                  {syncQrDataUrl ? (
                    <img
                      src={syncQrDataUrl}
                      alt="Kode QR untuk menghubungkan HP dengan kode sinkron ini"
                      width={200}
                      height={200}
                      className="w-[200px] h-[200px] rounded bg-white p-1 border border-outline-variant"
                    />
                  ) : (
                    <div className="w-[200px] h-[200px] rounded border border-dashed border-outline-variant flex items-center justify-center text-body-sm text-on-surface-variant text-center p-2">
                      Kode QR sedang disiapkan...
                    </div>
                  )}
                  <p className="text-body-sm text-on-surface-variant text-center">
                    Buka kamera HP, arahkan ke gambar ini, lalu ketuk link yang muncul. HP langsung terhubung dan
                    datanya ikut sama otomatis.
                  </p>
                </div>

                <div className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
                  <span className="font-label text-label-md text-on-surface">Kode Sinkron</span>
                  <div className="flex items-center gap-gutter-sm">
                    <code className="flex-1 min-w-0 font-mono text-body-md text-on-surface break-all">
                      {showSyncCode ? syncCode : maskSyncCode(syncCode)}
                    </code>
                    <button
                      type="button"
                      onClick={() => setShowSyncCode((prev) => !prev)}
                      aria-label={showSyncCode ? 'Sembunyikan kode sinkron' : 'Tampilkan kode sinkron'}
                      className="w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container shrink-0"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        {showSyncCode ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-gutter-sm">
                    <button
                      type="button"
                      onClick={() => void handleCopySyncCode()}
                      className="min-h-[36px] px-3 rounded border border-outline-variant font-label text-label-md inline-flex items-center gap-1.5 hover:bg-surface-container"
                    >
                      <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                        content_copy
                      </span>
                      <span>Salin Kode</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopySyncLink()}
                      className="min-h-[36px] px-3 rounded border border-outline-variant font-label text-label-md inline-flex items-center gap-1.5 hover:bg-surface-container"
                    >
                      <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                        link
                      </span>
                      <span>Salin Link Sinkron</span>
                    </button>
                  </div>
                  {syncCopiedMsg && (
                    <p role="status" className="text-body-sm text-on-success-container">
                      {syncCopiedMsg}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <OfflineIndicator />
    </div>
    </MotionConfig>
  );
}
