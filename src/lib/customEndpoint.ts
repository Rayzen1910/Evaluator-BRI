/**
 * Klien endpoint chat OpenAI-compatible untuk Evaluator BRI (OpenRouter, DeepSeek, 9Router,
 * atau custom). Menangani simpan/muat konfigurasi di localStorage, pemanggilan chat
 * completion dengan retry/timeout, fallback proxy server saat CORS, dan penyamaran API key.
 */
import { maskApiKeyValues, safeGetItem, safeRemoveItem, safeSetItem } from './evaluatorCore';

export type CustomEndpointPreset = 'openrouter' | 'deepseek' | '9router' | 'custom';

export interface CustomEndpointPresetValues {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface CustomEndpointEntry {
  id: string;
  enabled: boolean;
  preset: CustomEndpointPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface CustomEndpointConfig {
  enabled: boolean;
  preset: CustomEndpointPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Profil tersimpan terpisah per preset agar API key tidak tertukar saat pindah layanan. */
  presets?: Partial<Record<CustomEndpointPreset, CustomEndpointPresetValues>>;
  /** Tumpukan multi-endpoint yang dicoba berurutan saat Cabang A berjalan. */
  entries?: CustomEndpointEntry[];
}

export interface CustomChatCompletionOptions {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number;
}

export interface CustomEndpointTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export const CUSTOM_ENDPOINT_STORAGE_KEY = 'custom_openai_endpoint_config';

export const CUSTOM_ENDPOINT_PRESETS: Record<
  CustomEndpointPreset,
  { label: string; baseUrl: string; defaultModel: string }
> = {
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat',
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  '9router': {
    label: '9Router',
    baseUrl: 'http://localhost:20128/v1',
    defaultModel: 'default',
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    baseUrl: '',
    defaultModel: '',
  },
};

export const DEFAULT_CUSTOM_ENDPOINT_CONFIG: CustomEndpointConfig = {
  enabled: false,
  preset: 'openrouter',
  baseUrl: CUSTOM_ENDPOINT_PRESETS.openrouter.baseUrl,
  apiKey: '',
  model: CUSTOM_ENDPOINT_PRESETS.openrouter.defaultModel,
};

/**
 * Error terstruktur untuk kegagalan endpoint custom.
 * Konstruktor: `message`, `status` HTTP opsional, dan `code` kategori opsional;
 * `name` selalu "CustomEndpointError" agar mudah dibedakan di UI.
 */
export class CustomEndpointError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'CustomEndpointError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Menyamarkan API key yang muncul di teks (mis. pesan error) sebelum ditampilkan.
 * Input: `text` dan `apiKey` opsional.
 * Return: teks dengan nilai rahasia diganti `***`.
 */
export function maskSecret(text: string, apiKey?: string): string {
  const keys = apiKey?.trim() ? [apiKey.trim()] : [];
  return maskApiKeyValues(text, keys);
}

/**
 * Memuat konfigurasi endpoint custom dari localStorage.
 * Return: CustomEndpointConfig tervalidasi (preset dikenal, field string di-trim);
 * kembali ke konfigurasi default bila belum ada atau JSON rusak.
 */
export function loadCustomEndpointConfig(): CustomEndpointConfig {
  const raw = safeGetItem(CUSTOM_ENDPOINT_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_CUSTOM_ENDPOINT_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<CustomEndpointConfig>;
    const preset: CustomEndpointPreset =
      parsed.preset === 'openrouter' ||
      parsed.preset === 'deepseek' ||
      parsed.preset === '9router' ||
      parsed.preset === 'custom'
        ? parsed.preset
        : 'openrouter';
    const baseUrl = typeof parsed.baseUrl === 'string' ? parsed.baseUrl.trim() : '';
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
    const model = typeof parsed.model === 'string' ? parsed.model.trim() : '';
    const rawPresets = parsed.presets && typeof parsed.presets === 'object' ? parsed.presets : {};
    const presets: Partial<Record<CustomEndpointPreset, CustomEndpointPresetValues>> = {};
    for (const key of ['openrouter', 'deepseek', '9router', 'custom'] as CustomEndpointPreset[]) {
      const entry = rawPresets[key];
      if (entry && typeof entry === 'object') {
        presets[key] = {
          baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl.trim() : '',
          apiKey: typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '',
          model: typeof entry.model === 'string' ? entry.model.trim() : '',
        };
      }
    }
    if (!presets[preset] && (baseUrl || apiKey || model)) {
      presets[preset] = { baseUrl, apiKey, model };
    }
    const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const entries: CustomEndpointEntry[] = [];
    for (const item of rawEntries) {
      if (!item || typeof item !== 'object') continue;
      const itemPreset: CustomEndpointPreset =
        item.preset === 'openrouter' ||
        item.preset === 'deepseek' ||
        item.preset === '9router' ||
        item.preset === 'custom'
          ? item.preset
          : 'custom';
      const itemBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl.trim() : '';
      const itemApiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
      const itemModel = typeof item.model === 'string' ? item.model.trim() : '';
      if (!itemBaseUrl || !itemApiKey || !itemModel) continue;
      entries.push({
        id:
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : `ep_${Date.now()}_${entries.length}`,
        enabled: item.enabled !== false,
        preset: itemPreset,
        baseUrl: itemBaseUrl,
        apiKey: itemApiKey,
        model: itemModel,
      });
    }
    if (entries.length === 0 && baseUrl && apiKey && model) {
      entries.push({
        id: `ep_legacy_${preset}`,
        enabled: true,
        preset,
        baseUrl,
        apiKey,
        model,
      });
    }
    return {
      enabled: Boolean(parsed.enabled),
      preset,
      baseUrl,
      apiKey,
      model,
      presets,
      entries,
    };
  } catch {
    return { ...DEFAULT_CUSTOM_ENDPOINT_CONFIG };
  }
}

/**
 * Menyimpan konfigurasi endpoint custom ke localStorage.
 * Input: `config`.
 * Efek samping: nilai dinormalisasi (trim) lalu ditulis sebagai JSON; tidak mengembalikan nilai.
 */
export function saveCustomEndpointConfig(config: CustomEndpointConfig): void {
  const baseUrl = config.baseUrl.trim();
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();
  const presets: Partial<Record<CustomEndpointPreset, CustomEndpointPresetValues>> = {
    ...(config.presets || {}),
    [config.preset]: { baseUrl, apiKey, model },
  };
  const entries: CustomEndpointEntry[] = Array.isArray(config.entries)
    ? config.entries
        .map((e, idx) => ({
          id: (e.id || `ep_${Date.now()}_${idx}`).trim(),
          enabled: e.enabled !== false,
          preset: e.preset,
          baseUrl: e.baseUrl.trim(),
          apiKey: e.apiKey.trim(),
          model: e.model.trim(),
        }))
        .filter((e) => Boolean(e.baseUrl && e.apiKey && e.model))
    : [];
  const normalized: CustomEndpointConfig = {
    enabled: Boolean(config.enabled),
    preset: config.preset,
    baseUrl,
    apiKey,
    model,
    presets,
    entries,
  };
  safeSetItem(CUSTOM_ENDPOINT_STORAGE_KEY, JSON.stringify(normalized));
}

/**
 * Menghapus konfigurasi endpoint custom dari localStorage.
 * Efek samping: item storage dihapus; tidak mengembalikan nilai.
 */
export function clearCustomEndpointConfig(): void {
  safeRemoveItem(CUSTOM_ENDPOINT_STORAGE_KEY);
}

/**
 * Mengembalikan seluruh endpoint aktif yang lengkap secara berurutan (untuk failover Cabang A).
 */
export function getActiveCustomEndpoints(
  config: CustomEndpointConfig | null | undefined
): CustomEndpointConfig[] {
  if (!config || !config.enabled) return [];
  const activeFromEntries = (config.entries || [])
    .filter((e) => e.enabled !== false && e.baseUrl.trim() && e.apiKey.trim() && e.model.trim())
    .map((e) => ({
      enabled: true,
      preset: e.preset,
      baseUrl: e.baseUrl.trim(),
      apiKey: e.apiKey.trim(),
      model: e.model.trim(),
    }));
  if (activeFromEntries.length > 0) return activeFromEntries;
  if (config.baseUrl.trim() && config.apiKey.trim() && config.model.trim()) {
    return [
      {
        enabled: true,
        preset: config.preset,
        baseUrl: config.baseUrl.trim(),
        apiKey: config.apiKey.trim(),
        model: config.model.trim(),
      },
    ];
  }
  return [];
}

/**
 * Memeriksa apakah endpoint custom siap dipakai.
 * Input: `config` (boleh null/undefined).
 * Return: true bila enabled dan minimal satu endpoint lengkap tersedia.
 */
export function isCustomEndpointConfigured(config: CustomEndpointConfig | null | undefined): boolean {
  return getActiveCustomEndpoints(config).length > 0;
}

/**
 * Menentukan apakah status HTTP layak dicoba ulang otomatis.
 * Input: `status` kode HTTP.
 * Return: true untuk 429, 500, dan 503.
 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 503;
}

/**
 * Menunggu `ms` milidetik sambil tetap bisa dibatalkan lewat AbortSignal.
 * Input: `ms` durasi jeda dan `signal` opsional.
 * Return: Promise yang resolve setelah jeda, atau reject dengan AbortError bila dibatalkan.
 */
function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

/**
 * Menggabungkan sinyal abort dari pemanggil dengan timeout internal.
 * Input: `parentSignal` dan `timeoutMs`.
 * Return: `{ signal, cleanup }`; cleanup wajib dipanggil untuk membersihkan timer/listener
 * setelah request selesai.
 */
function buildAbortSignal(parentSignal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Request timeout after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Memanggil endpoint chat completion OpenAI-compatible dan mengembalikan teks jawaban.
 * Input: `config` (baseUrl/apiKey/model) dan `options` (prompt sistem/user, signal, timeout, temperature).
 * Return: Promise<string> konten jawaban; otomatis retry sekali untuk 429/500/503, fallback
 * ke proxy `/api/evaluate/openai-proxy` saat CORS, dan melempar CustomEndpointError (API key
 * sudah disamarkan) bila gagal.
 */
export async function callCustomChatCompletion(
  config: CustomEndpointConfig,
  options: CustomChatCompletionOptions
): Promise<string> {
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();
  if (!baseUrl || !apiKey || !model) {
    throw new CustomEndpointError(
      'custom_endpoint_incomplete: baseUrl, apiKey, dan model wajib diisi.',
      400,
      'custom_endpoint_incomplete'
    );
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? 240_000;
  const temperature = options.temperature ?? 0.1;

  const sendOnce = async (useJsonMode: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model,
      temperature,
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt },
      ],
    };
    if (useJsonMode) {
      body.response_format = { type: 'json_object' };
    }
    const { signal, cleanup } = buildAbortSignal(options.signal, timeoutMs);
    try {
      try {
        return await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (err) {
        const isNetworkOrCorsError =
          err instanceof TypeError ||
          (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message));
        if (!isNetworkOrCorsError) {
          throw err;
        }
        return await fetch('/api/evaluate/openai-proxy', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            baseUrl,
            apiKey,
            payload: body,
          }),
          signal,
        });
      }
    } finally {
      cleanup();
    }
  };

  let useJsonMode = true;
  let retriesLeft = 1;

  while (true) {
    let response: Response;
    try {
      response = await sendOnce(useJsonMode);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && options.signal?.aborted) {
        throw err;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new CustomEndpointError(
        maskSecret(`custom_endpoint_network_error: ${rawMsg}`, apiKey),
        undefined,
        'custom_endpoint_network_error'
      );
    }

    if (response.ok) {
      let json: { choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }> };
      try {
        json = (await response.json()) as typeof json;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        throw new CustomEndpointError(
          maskSecret(`custom_endpoint_invalid_json: ${rawMsg}`, apiKey),
          502,
          'custom_endpoint_invalid_json'
        );
      }
      const content = json.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        const joined = content
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .join('');
        if (joined) return joined;
      }
      throw new CustomEndpointError(
        'custom_endpoint_empty_response: Respons endpoint tidak mengandung konten teks.',
        502,
        'custom_endpoint_empty_response'
      );
    }

    const rawErrorBody = await response.text().catch(() => '');
    const maskedBody = maskSecret(rawErrorBody, apiKey).slice(0, 300);

    // Fallback cleanly to plain text if the provider rejects response_format with 400.
    if (
      useJsonMode &&
      response.status === 400 &&
      /response_format|json_object|json mode/i.test(rawErrorBody)
    ) {
      useJsonMode = false;
      continue;
    }

    if (retriesLeft > 0 && isRetryableStatus(response.status)) {
      retriesLeft -= 1;
      await sleepWithSignal(1200, options.signal);
      continue;
    }

    throw new CustomEndpointError(
      maskSecret(
        `custom_endpoint_http_${response.status}: ${maskedBody || response.statusText || 'Request failed'}`,
        apiKey
      ),
      response.status,
      `custom_endpoint_http_${response.status}`
    );
  }
}

/**
 * Menguji koneksi ke endpoint custom dengan satu permintaan ping singkat.
 * Input: `config` dan `signal` opsional.
 * Return: CustomEndpointTestResult berisi `ok`, `latencyMs`, dan `message`; pesan error
 * disamarkan agar API key tidak bocor.
 */
export async function testConnection(
  config: CustomEndpointConfig,
  signal?: AbortSignal
): Promise<CustomEndpointTestResult> {
  const start = Date.now();
  try {
    await callCustomChatCompletion(config, {
      systemPrompt: 'Balas hanya dengan JSON valid: {"ok":true}',
      userPrompt: 'Ping koneksi.',
      signal,
      timeoutMs: 20_000,
      temperature: 0,
    });
    return {
      ok: true,
      latencyMs: Date.now() - start,
      message: `Koneksi ke ${config.preset} (${config.model}) berhasil.`,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: maskSecret(rawMsg, config.apiKey),
    };
  }
}
