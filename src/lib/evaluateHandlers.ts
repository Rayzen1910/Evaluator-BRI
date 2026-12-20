/**
 * Handler server/Edge untuk unggah video Gemini dan analisis evaluasi roleplay:
 * upload-init, upload-chunk, file-status, file-delete, serta analyze (SSE Pass 1 -> Pass 2).
 * Alur pipeline 6 tahap: Stage 1 checklist + Stage 2 unggah video/audio -> Stage 3-4 observasi
 * visual/gerakan -> Stage 5 transkripsi audio-only -> Stage 6 cross-check skrip (Cabang A teks + B visual);
 * Stage 7 re-verify opsional. Semua error upstream di-mask agar API key tidak bocor.
 */

import {
  GoogleGenAI,
  MediaResolution,
  ThinkingLevel,
  createPartFromUri,
  type ContentListUnion,
} from "@google/genai/web";
import {
  SYSTEM_INSTRUCTION_V6,
  VOCAL_ISOLATION_INSTRUCTION,
  PASS2_RESPONSE_SCHEMA,
  buildPass1ObservePrompt,
  buildPass2AuditPrompt,
  maskApiKeyValues,
} from "./evaluatorCore";

export { SYSTEM_INSTRUCTION_V6, VOCAL_ISOLATION_INSTRUCTION };

type ThinkingTask = "metadata" | "rubric";
type VideoProcessingMode = "STATIC" | "AGENTIC";

/**
 * Catat durasi sebuah tahap evaluasi ke console dengan format detik (`[EvalTimer]`).
 * @param stageName Nama tahap; startedAtMs timestamp mulai dalam milidetik.
 */
function logEvalTimer(stageName: string, startedAtMs: number): void {
  const seconds = ((Date.now() - startedAtMs) / 1000).toFixed(1);
  console.log(`[EvalTimer] ${stageName}: ${seconds}s`);
}

/**
 * Cek apakah model Gemini mendukung parameter `mediaProcessing` untuk Part video.
 * @param apiModel ID model; @returns true untuk helium/gemini-4/gemini-3.8/gemini-3.6.
 */
function supportsVideoProcessing(apiModel: string): boolean {
  return (
    apiModel === "gemini-helium" ||
    apiModel.startsWith("gemini-4") ||
    apiModel === "gemini-3.8-flash" ||
    apiModel === "gemini-3.6-flash"
  );
}

/**
 * Tentukan mode pemrosesan video (STATIC/AGENTIC) untuk model ini.
 * Selalu mengembalikan 'STATIC' agar klip roleplay tidak memicu round-trip AGENTIC yang lambat.
 */
function resolveVideoProcessingMode(_durationSeconds?: number): VideoProcessingMode {
  // Klip roleplay: STATIC default agar tidak ada round-trip AGENTIC yang lambat.
  return "STATIC";
}

/**
 * Ubah override Mode Berpikir dari body request menjadi enum ThinkingLevel.
 * Nilai tidak dikenal/kosong -> undefined (pakai default model).
 */
function parseThinkingLevelOverride(value: unknown): ThinkingLevel | undefined {
  if (typeof value !== "string") return undefined;
  switch (value.trim().toUpperCase()) {
    case "LOW":
      return ThinkingLevel.LOW;
    case "MEDIUM":
      return ThinkingLevel.MEDIUM;
    case "HIGH":
      return ThinkingLevel.HIGH;
    case "XHIGH":
      return ThinkingLevel.XHIGH;
    default:
      return undefined;
  }
}

// Routing thinking per tugas: metadata/SLA ringan -> MINIMAL pada gemini-helium (LOW pada
// gemini-4-hydrogen), rubrik inti -> HIGH (tidak pernah xhigh), model lain mengikuti plafon preset-nya.
// Override manual Mode Berpikir hanya berlaku untuk penilaian rubrik (Pass 2) saat bukan compact retry.
/**
 * Routing level berpikir per tugas: metadata ringan -> MINIMAL/LOW, rubrik -> HIGH.
 * Override manual hanya berlaku untuk rubrik non-compact retry; model tanpa thinking -> undefined.
 */
function resolveThinkingLevel(
  modelSpec: { presetId: string; thinkingLevel?: ThinkingLevel },
  task: ThinkingTask,
  compactRetry = false,
  override?: ThinkingLevel
): ThinkingLevel | undefined {
  if (task === "rubric" && !compactRetry && override) return override;
  if (modelSpec.presetId === "gemini-helium") {
    return compactRetry || task === "metadata"
      ? ThinkingLevel.MINIMAL
      : ThinkingLevel.HIGH;
  }
  if (!modelSpec.thinkingLevel) return undefined;
  if (compactRetry || task === "metadata") return ThinkingLevel.LOW;
  if (modelSpec.presetId === "gemini-4-hydrogen") return ThinkingLevel.HIGH;
  return modelSpec.thinkingLevel;
}

export const MODEL_CHAIN = [
  {
    presetId: "gemini-helium",
    apiModel: "gemini-helium",
    label: "Gemini Helium",
    thinkingLevel: ThinkingLevel.HIGH,
  },
  {
    presetId: "gemini-4-hydrogen",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    thinkingLevel: ThinkingLevel.HIGH,
  },
  {
    presetId: "gemini-4-hydrogen-fast",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Cepat)",
    thinkingLevel: ThinkingLevel.MEDIUM,
  },
  {
    presetId: "gemini-3.8-flash",
    apiModel: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    thinkingLevel: ThinkingLevel.LOW,
  },
  {
    presetId: "gemini-3.6-flash",
    apiModel: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    thinkingLevel: undefined,
  },
] as const;

export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
// 2 MiB: kelipatan persis 256 KiB untuk Google Resumable Upload dan aman di bawah limit 4.5 MB Vercel.
export const STATELESS_CHUNK_BYTES = 2 * 1024 * 1024;
const GEMINI_UPLOAD_PREFIX = "https://generativelanguage.googleapis.com/upload/";
const GEMINI_FILE_NAME_REGEX = /^files\/[a-zA-Z0-9._-]+$/;
const GEMINI_FILE_URI_PREFIX = "https://generativelanguage.googleapis.com/";

/**
 * Samarkan API key dari pesan error upstream sebelum dikirim ke klien.
 * @returns Pesan error ter-mask, atau `fallback` bila kosong.
 */
function maskServerError(raw: unknown, fallback: string, apiKey?: string): string {
  const msg = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  const masked = maskApiKeyValues(msg || fallback, apiKey ? [apiKey] : []);
  return masked || fallback;
}

/**
 * Ambil Gemini API key dari header request `x-gemini-api-key`.
 * @returns Key ter-trim atau undefined bila tidak ada.
 */
function resolveRequestApiKey(req: Request): string | undefined {
  return req.headers.get("x-gemini-api-key")?.trim() || undefined;
}

/**
 * Buat instance GoogleGenAI dari API key (HTTP timeout 120 detik).
 * Melempar Error berbahasa Indonesia bila API key kosong.
 */
function getGeminiClient(apiKeyOverride?: string): GoogleGenAI {
  const apiKey = apiKeyOverride?.trim();
  if (!apiKey) {
    throw new Error(
      "API Key Gemini belum diisi. Masukkan API Key Anda di halaman awal atau menu Settings > Konfigurasi API Key."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 120_000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

/**
 * Bungkus data menjadi Response JSON UTF-8 tanpa cache.
 * @param data Payload; @param status Kode HTTP (default 200).
 */
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Tebak MIME type video dari MIME yang diberikan atau ekstensi nama file.
 * Fallback ke 'video/mp4' bila tidak dikenali.
 */
export function inferVideoMimeType(filename: string, providedMime?: string): string {
  if (providedMime && providedMime.startsWith("video/")) {
    return providedMime;
  }
  const lower = (filename || "").toLowerCase();
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".avi")) return "video/x-msvideo";
  return "video/mp4";
}

/**
 * Susun rantai fallback model mulai dari model awal yang dipilih.
 * Model tidak dikenal -> seluruh MODEL_CHAIN dari awal.
 */
export function buildFallbackChain(initialModel: string): Array<(typeof MODEL_CHAIN)[number]> {
  const idx = MODEL_CHAIN.findIndex((m) => m.presetId === initialModel);
  if (idx === -1) return [...MODEL_CHAIN];
  return MODEL_CHAIN.slice(idx);
}

/**
 * Validasi format nama file Gemini (`files/<id>`).
 * @returns true bila cocok dengan regex nama file Gemini.
 */
export function validateGeminiFileName(name: string): boolean {
  return GEMINI_FILE_NAME_REGEX.test(name);
}

/**
 * Pastikan URI file Gemini memakai https dan host generativelanguage.googleapis.com.
 * @returns true bila valid; false bila format/host salah.
 */
export function validateGeminiFileUri(uri: string): boolean {
  if (!uri.startsWith(GEMINI_FILE_URI_PREFIX)) return false;
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "https:" && parsed.hostname === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

/**
 * Cek apakah teks respons AI berisi objek JSON valid (setelah melepas pagar kode).
 * Mencoba teks penuh lalu potongan `{...}`; false bila tidak ada JSON valid.
 */
export function isValidEvalJsonResponse(rawText: string): boolean {
  const cleaned = (rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const candidates = [cleaned];
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first !== -1 && last > first) {
    candidates.push(cleaned.slice(first, last + 1));
  }
  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") return true;
    } catch {
      // try next candidate
    }
  }
  return false;
}

/**
 * Ekstrak kode status HTTP (400/401/403/404/408/413/429/5xx) dari error Gemini.
 * @returns Status numerik atau undefined bila tidak terdeteksi.
 */
function getHttpStatusFromError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record.status === "number") return record.status;
  if (typeof record.code === "number") return record.code;
  const msg = typeof record.message === "string" ? record.message : "";
  const match = msg.match(/\b(400|401|403|404|408|413|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

/**
 * Deteksi apakah error 400/404 berasal dari parameter thinkingLevel yang ditolak model.
 * @returns true bila perlu menurunkan/membuang level berpikir.
 */
function isThinkingLevelUnsupported(err: unknown): boolean {
  const status = getHttpStatusFromError(err);
  if (status !== 400 && status !== 404) return false;
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return !msg || msg.includes("thinking") || msg.includes("invalid argument");
}

/**
 * Deteksi penolakan parameter responseJsonSchema oleh model (400/404).
 * @returns true bila schema perlu dibuang dan fallback ke prompt JSON.
 */
function isResponseJsonSchemaUnsupported(err: unknown): boolean {
  const status = getHttpStatusFromError(err);
  if (status !== 400 && status !== 404) return false;
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    msg.includes("responsejsonschema") ||
    msg.includes("response_json_schema") ||
    msg.includes("schema") ||
    msg.includes("invalid argument")
  );
}

/**
 * Deteksi penolakan parameter mediaResolution oleh model (400/404).
 * @returns true bila resolusi media perlu diturunkan.
 */
function isMediaResolutionUnsupported(err: unknown): boolean {
  const status = getHttpStatusFromError(err);
  if (status !== 400 && status !== 404) return false;
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return msg.includes("media") || msg.includes("resolution") || msg.includes("invalid argument");
}

/**
 * Deteksi penolakan field mediaProcessing pada Part video (400/404).
 * @returns true bila pemrosesan video perlu dibuang.
 */
function isProcessingUnsupported(err: unknown): boolean {
  const status = getHttpStatusFromError(err);
  if (status !== 400 && status !== 404) return false;
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    msg.includes("processing") ||
    msg.includes("agentic") ||
    msg.includes("static") ||
    msg.includes("mediaprocessing") ||
    msg.includes("media_processing") ||
    msg.includes("invalid argument")
  );
}

/**
 * Tambahkan field `mediaProcessing` ke setiap Part video (fileData/inlineData) secara rekursif.
 * @returns salinan struktur dengan mode pemrosesan diterapkan pada Part video.
 */
function applyMediaProcessingToVideoParts<T>(
  value: T,
  processing: VideoProcessingMode
): T {
  if (Array.isArray(value)) {
    return value.map((item) => applyMediaProcessingToVideoParts(item, processing)) as T;
  }
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = applyMediaProcessingToVideoParts(val, processing);
  }
  const fileData = out.fileData as { mimeType?: unknown } | undefined;
  const inlineData = out.inlineData as { mimeType?: unknown } | undefined;
  const mimeType =
    typeof fileData?.mimeType === "string"
      ? fileData.mimeType
      : typeof inlineData?.mimeType === "string"
        ? inlineData.mimeType
        : "";
  if (mimeType.toLowerCase().startsWith("video/")) {
    out.mediaProcessing = processing;
  }
  return out as T;
}

/**
 * Encode byte Uint8Array menjadi string base64 URL-safe tanpa padding.
 * Dipakai untuk payload token unggah.
 */
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Decode string base64 URL-safe (mengembalikan padding) menjadi Uint8Array.
 * Dipakai saat verifikasi token unggah.
 */
function fromBase64Url(str: string): Uint8Array {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Hitung tanda tangan HMAC-SHA256 lalu encode base64 URL-safe.
 * Secret dikombinasikan dengan prefix `bri-eval-upload:`.
 */
async function hmacSha256(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`bri-eval-upload:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

/**
 * Bandingkan dua string dengan waktu konstan untuk mencegah timing attack.
 * @returns true bila panjang dan seluruh karakter sama.
 */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Tandatangani token unggah berisi URL upload dan waktu kedaluwarsa (default 30 menit).
 * Melempar Error bila URL bukan endpoint upload Gemini; @returns token `payload.sig`.
 */
export async function signUploadToken(
  uploadUrl: string,
  secret: string,
  ttlMs = 30 * 60 * 1000
): Promise<string> {
  if (!uploadUrl.startsWith(GEMINI_UPLOAD_PREFIX)) {
    throw new Error("URL unggahan Gemini tidak valid.");
  }
  const payload = JSON.stringify({ u: uploadUrl, exp: Date.now() + ttlMs });
  const encodedPayload = toBase64Url(new TextEncoder().encode(payload));
  const sig = await hmacSha256(secret, encodedPayload);
  return `${encodedPayload}.${sig}`;
}

/**
 * Verifikasi tanda tangan HMAC, masa berlaku, dan host URL token unggah.
 * @returns URL upload valid atau null bila token tidak valid/kedaluwarsa.
 */
export async function verifyUploadToken(
  token: string,
  secret: string,
  nowMs = Date.now()
): Promise<string | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = await hmacSha256(secret, encodedPayload);
  if (!constantTimeEquals(sig, expectedSig)) return null;

  try {
    const decoded = new TextDecoder().decode(fromBase64Url(encodedPayload));
    const parsed = JSON.parse(decoded) as { u?: unknown; exp?: unknown };
    if (typeof parsed.u !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp < nowMs) return null;
    if (!parsed.u.startsWith(GEMINI_UPLOAD_PREFIX)) return null;
    const urlObj = new URL(parsed.u);
    if (urlObj.protocol !== "https:" || urlObj.hostname !== "generativelanguage.googleapis.com") {
      return null;
    }
    return parsed.u;
  } catch {
    return null;
  }
}

/**
 * POST /api/evaluate/upload-init: mulai sesi resumable upload ke Gemini Files API.
 * Body: filename, mimeType, totalSize; validasi ukuran 1 B-500 MB lalu kembalikan
 * uploadUrl, uploadToken (HMAC), chunkSize, dan mimeType. Error -> Response JSON 4xx/5xx.
 */
export async function handleUploadInit(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "API Key Gemini belum diisi. Masukkan API Key Anda di menu Settings > Konfigurasi API Key.",
      },
      401
    );
  }

  let body: { filename?: unknown; mimeType?: unknown; totalSize?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "Format permintaan tidak valid." }, 400);
  }

  const rawFilename =
    typeof body.filename === "string"
      ? body.filename.split(/[\\/]/).pop() || "video.mp4"
      : "video.mp4";
  const totalSize = Number(body.totalSize ?? 0);
  const mimeType = inferVideoMimeType(
    rawFilename,
    typeof body.mimeType === "string" ? body.mimeType : undefined
  );

  if (!Number.isFinite(totalSize) || totalSize <= 0 || totalSize > MAX_VIDEO_BYTES) {
    return jsonResponse({ error: "Ukuran video harus antara 1 byte hingga 500 MB." }, 400);
  }

  try {
    const clientOrigin = req.headers.get("origin");
    const initHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(Math.round(totalSize)),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "x-goog-api-key": apiKey,
    };
    if (clientOrigin) {
      initHeaders.Origin = clientOrigin;
    }

    const startRes = await fetch(
      "https://generativelanguage.googleapis.com/upload/v1beta/files",
      {
        method: "POST",
        headers: initHeaders,
        body: JSON.stringify({ file: { display_name: rawFilename } }),
      }
    );

    if (!startRes.ok) {
      const errText = await startRes.text().catch(() => "");
      if (startRes.status === 400 || startRes.status === 401 || startRes.status === 403) {
        return jsonResponse(
          {
            error: `Akses Gemini API ditolak (${startRes.status}). Periksa kembali API Key Anda di menu Settings > Konfigurasi API Key.`,
          },
          startRes.status
        );
      }
      return jsonResponse(
        {
          error: `Gagal memulai sesi unggah Gemini (${startRes.status}): ${maskServerError(errText.slice(0, 140), "Upstream error", apiKey)}`,
        },
        startRes.status >= 400 ? startRes.status : 502
      );
    }

    const uploadUrl =
      startRes.headers.get("x-goog-upload-url") || startRes.headers.get("X-Goog-Upload-URL");
    if (!uploadUrl || !uploadUrl.startsWith(GEMINI_UPLOAD_PREFIX)) {
      return jsonResponse(
        { error: "Server Gemini tidak mengembalikan URL unggahan yang valid." },
        502
      );
    }

    const uploadToken = await signUploadToken(uploadUrl, apiKey);
    return jsonResponse({
      uploadUrl,
      uploadToken,
      chunkSize: 8 * 1024 * 1024, // 8 MiB: kelipatan persis 8388608 byte chunk granularity Google
      mimeType,
    });
  } catch (err) {
    return jsonResponse({ error: maskServerError(err, "Gagal menghubungi server Gemini.", apiKey) }, 502);
  }
}

/**
 * POST /api/evaluate/upload-chunk: teruskan satu potongan video ke URL upload Gemini.
 * Header: x-upload-token, x-upload-offset, x-upload-final; ukuran chunk maks 4 MB.
 * Potongan final mengembalikan metadata file Gemini; token/offset invalid -> 401/400.
 */
export async function handleUploadChunk(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    return jsonResponse({ error: "API Key Gemini belum diisi." }, 401);
  }

  const token = req.headers.get("x-upload-token") || "";
  const uploadUrl = await verifyUploadToken(token, apiKey);
  if (!uploadUrl) {
    return jsonResponse(
      { error: "Sesi unggahan tidak valid atau sudah kedaluwarsa. Silakan ulangi." },
      401
    );
  }

  const offset = Number(req.headers.get("x-upload-offset") ?? "-1");
  const isFinal = req.headers.get("x-upload-final") === "1";
  if (!Number.isInteger(offset) || offset < 0) {
    return jsonResponse({ error: "Offset unggahan tidak valid." }, 400);
  }

  let chunkBytes: ArrayBuffer;
  try {
    chunkBytes = await req.arrayBuffer();
  } catch {
    return jsonResponse({ error: "Gagal membaca potongan video." }, 400);
  }

  if (chunkBytes.byteLength === 0 || chunkBytes.byteLength > 4 * 1024 * 1024) {
    return jsonResponse({ error: "Ukuran potongan video tidak valid (maks 4 MB per bagian)." }, 400);
  }

  const uploadCommand = isFinal ? "upload, finalize" : "upload";

  try {
    const upstreamRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "X-Goog-Upload-Command": uploadCommand,
        "X-Goog-Upload-Offset": String(offset),
        "Content-Type": "application/octet-stream",
      },
      body: chunkBytes,
    });

    const uploadStatus =
      upstreamRes.headers.get("x-goog-upload-status") ||
      upstreamRes.headers.get("X-Goog-Upload-Status") ||
      "";

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text().catch(() => "");
      return jsonResponse(
        {
          error: `Gagal mengirim potongan video ke Gemini (${upstreamRes.status}): ${maskServerError(errText.slice(0, 140), "Upstream error", apiKey)}`,
        },
        upstreamRes.status >= 400 ? upstreamRes.status : 502
      );
    }

    if (!isFinal) {
      return jsonResponse({ ok: true, status: uploadStatus || "active" });
    }

    const payload = (await upstreamRes.json().catch(() => ({}))) as {
      file?: { name?: string; uri?: string; mimeType?: string; state?: string };
    };
    const file = payload.file;
    if (!file || !file.name) {
      return jsonResponse(
        { error: "Upload selesai tetapi data file Gemini tidak lengkap." },
        502
      );
    }

    return jsonResponse({
      ok: true,
      status: uploadStatus || "final",
      file: {
        name: file.name,
        uri: file.uri,
        mimeType: file.mimeType,
        state: file.state,
      },
    });
  } catch (err) {
    return jsonResponse({ error: maskServerError(err, "Koneksi ke Gemini terputus saat unggah.", apiKey) }, 502);
  }
}

/**
 * GET /api/evaluate/file-status?name=...: cek status pemrosesan file video di Gemini.
 * @returns nama, uri, mimeType, state file; error diteruskan dengan status asli/502.
 */
export async function handleFileStatus(req: Request): Promise<Response> {
  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const url = new URL(req.url);
  const name = (url.searchParams.get("name") || "").trim();
  if (!validateGeminiFileName(name)) {
    return jsonResponse({ error: "Nama file Gemini tidak valid." }, 400);
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    return jsonResponse({ error: "API Key Gemini belum diisi." }, 401);
  }
  try {
    const ai = getGeminiClient(apiKey);
    const file = await ai.files.get({ name });
    return jsonResponse({
      name: file.name,
      uri: file.uri,
      mimeType: file.mimeType,
      state: file.state,
    });
  } catch (err) {
    const status = getHttpStatusFromError(err) || 502;
    return jsonResponse({ error: maskServerError(err, "Gagal memeriksa status file video.", apiKey) }, status);
  }
}

/**
 * POST /api/evaluate/file-delete: hapus file video dari Gemini (cleanup best-effort).
 * Body: { name }; error penghapusan diabaikan dan selalu membalas { ok: true }.
 */
export async function handleFileDelete(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  let body: { name?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse({ ok: false }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!validateGeminiFileName(name)) {
    return jsonResponse({ ok: false }, 400);
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    return jsonResponse({ ok: false, error: "API Key Gemini belum diisi." }, 401);
  }

  try {
    const ai = getGeminiClient(apiKey);
    await ai.files.delete({ name });
  } catch {
    // Ignore cleanup errors
  }
  return jsonResponse({ ok: true });
}

/**
 * POST /api/evaluate/analyze: SSE analisis video server untuk satu model.
 * Pass 1 observasi video (opsional isolateVoice) -> Pass 2 audit JSON schema; kirim event
 * progress/result/error dengan heartbeat. Fallback bertahap membuang parameter API yang ditolak.
 */
export async function handleAnalyzeStream(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "API Key Gemini belum diisi. Masukkan API Key Anda di menu Settings > Konfigurasi API Key.",
      },
      401
    );
  }

  let body: {
    fileUri?: unknown;
    mimeType?: unknown;
    modelPresetId?: unknown;
    userPrompt?: unknown;
    isolateVoice?: unknown;
    durationSeconds?: unknown;
    compactRetry?: unknown;
    thinkingLevel?: unknown;
  } = {};

  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "Format permintaan analisis tidak valid." }, 400);
  }

  const fileUri = typeof body.fileUri === "string" ? body.fileUri.trim() : "";
  const mimeType = typeof body.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "video/mp4";
  const modelPresetId =
    typeof body.modelPresetId === "string" ? body.modelPresetId.trim() : "gemini-helium";
  const userPrompt = typeof body.userPrompt === "string" ? body.userPrompt : "";
  const isolateVoice = body.isolateVoice === true || body.isolateVoice === "true";
  const compactRetry = body.compactRetry === true || body.compactRetry === "true";
  const thinkingLevelOverride = parseThinkingLevelOverride(body.thinkingLevel);
  const rawDur = Number(body.durationSeconds);
  const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined;

  if (!validateGeminiFileUri(fileUri)) {
    return jsonResponse({ error: "URI file video Gemini tidak valid." }, 400);
  }
  if (!userPrompt.trim()) {
    return jsonResponse({ error: "Panduan roleplay wajib disertakan." }, 400);
  }

  const modelSpec =
    MODEL_CHAIN.find((m) => m.presetId === modelPresetId) || MODEL_CHAIN[0];
  const isHeliumModel = modelSpec.presetId === "gemini-helium";

  const systemInstruction = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;

  const pass1Prompt = buildPass1ObservePrompt({ isolateVoice, durationSeconds });

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeSend = (payload: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const safePing = () => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keepalive\n\n`));
        } catch {
          closed = true;
        }
      };

      // Kirim byte pertama segera agar tidak terkena batas initial response timeout
      safePing();
      const heartbeat = setInterval(safePing, 4000);

      try {
        const ai = getGeminiClient(apiKey);
        const requestedThinking = resolveThinkingLevel(
          modelSpec,
          "rubric",
          compactRetry,
          thinkingLevelOverride
        );

        const streamPass = async (options: {
          contents: ContentListUnion;
          systemInstruction?: string;
          mediaResolution?: MediaResolution;
          thinkingLevel?: ThinkingLevel;
          processing?: VideoProcessingMode;
          responseMimeType?: string;
          responseJsonSchema?: unknown;
          temperature: number;
          onDelta?: (text: string) => void;
        }): Promise<string> => {
          const buildConfig = (
            mediaResolution: MediaResolution | undefined,
            thinkingLevel: ThinkingLevel | undefined,
            responseJsonSchema: unknown
          ) => {
            const config: Record<string, unknown> = {
              abortSignal: req.signal,
            };
            // Helium: temperature/topP/topK dibiarkan kosong (fixed server-side).
            if (!isHeliumModel) {
              config.temperature = options.temperature;
            }
            if (options.systemInstruction) {
              config.systemInstruction = options.systemInstruction;
            }
            if (options.responseMimeType) {
              config.responseMimeType = options.responseMimeType;
            }
            if (responseJsonSchema) {
              config.responseJsonSchema = responseJsonSchema;
            }
            if (mediaResolution) {
              config.mediaResolution = mediaResolution;
            }
            if (thinkingLevel) {
              config.thinkingConfig = { thinkingLevel };
            }
            return config;
          };

          const startStream = (
            contents: ContentListUnion,
            mediaResolution: MediaResolution | undefined,
            thinkingLevel: ThinkingLevel | undefined,
            responseJsonSchema: unknown
          ) =>
            ai.models.generateContentStream({
              model: modelSpec.apiModel,
              contents,
              config: buildConfig(mediaResolution, thinkingLevel, responseJsonSchema),
            });

          let streamResp;
          {
            // Fallback aman bertahap: buang mediaProcessing bila ditolak,
            // mediaResolution (Pass 1 mulai HIGH) -> MEDIUM -> LOW, thinking -> (tanpa thinking),
            // dan responseJsonSchema dibuang bila ditolak model (prompt JSON tetap berlaku).
            let curContents: ContentListUnion = options.contents;
            let curMedia = options.mediaResolution;
            let curThinking = options.thinkingLevel ?? requestedThinking;
            let curSchema = options.responseJsonSchema;
            let curProcessing = options.processing;
            for (let attempt = 0; ; attempt++) {
              try {
                const requestContents = curProcessing
                  ? applyMediaProcessingToVideoParts(curContents, curProcessing)
                  : curContents;
                streamResp = await startStream(
                  requestContents,
                  curMedia,
                  curThinking,
                  curSchema
                );
                break;
              } catch (err) {
                let degraded = false;
                const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
                const isGenericInvalid = msg.includes("invalid argument");
                const explicitProcessing =
                  msg.includes("processing") ||
                  msg.includes("agentic") ||
                  msg.includes("static") ||
                  msg.includes("mediaprocessing") ||
                  msg.includes("media_processing");
                const explicitSchema =
                  msg.includes("responsejsonschema") ||
                  msg.includes("response_json_schema") ||
                  msg.includes("schema");
                const explicitMedia = msg.includes("media") || msg.includes("resolution");
                const explicitThinking = msg.includes("thinking");

                if (curProcessing && explicitProcessing && isProcessingUnsupported(err)) {
                  curProcessing = undefined;
                  degraded = true;
                }
                if (curSchema && explicitSchema && isResponseJsonSchemaUnsupported(err)) {
                  curSchema = undefined;
                  degraded = true;
                }
                if (curMedia && explicitMedia && isMediaResolutionUnsupported(err)) {
                  if (curMedia === MediaResolution.MEDIA_RESOLUTION_HIGH) {
                    curMedia = MediaResolution.MEDIA_RESOLUTION_MEDIUM;
                    degraded = true;
                  } else if (curMedia === MediaResolution.MEDIA_RESOLUTION_MEDIUM) {
                    curMedia = MediaResolution.MEDIA_RESOLUTION_LOW;
                    degraded = true;
                  }
                }
                if (curThinking && explicitThinking && isThinkingLevelUnsupported(err)) {
                  if (curThinking === ThinkingLevel.XHIGH) {
                    curThinking = ThinkingLevel.HIGH;
                    degraded = true;
                  } else if (curThinking === ThinkingLevel.HIGH) {
                    curThinking = ThinkingLevel.MEDIUM;
                    degraded = true;
                  } else if (
                    curThinking === ThinkingLevel.MEDIUM ||
                    curThinking === ThinkingLevel.LOW ||
                    curThinking === ThinkingLevel.MINIMAL
                  ) {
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
                  } else if (curThinking === ThinkingLevel.XHIGH) {
                    curThinking = ThinkingLevel.HIGH;
                    degraded = true;
                  } else if (
                    curThinking === ThinkingLevel.MEDIUM ||
                    curThinking === ThinkingLevel.LOW ||
                    curThinking === ThinkingLevel.MINIMAL
                  ) {
                    curThinking = undefined;
                    degraded = true;
                  } else if (curThinking === ThinkingLevel.HIGH) {
                    curThinking = ThinkingLevel.MEDIUM;
                    degraded = true;
                  } else if (curMedia === MediaResolution.MEDIA_RESOLUTION_HIGH) {
                    curMedia = MediaResolution.MEDIA_RESOLUTION_MEDIUM;
                    degraded = true;
                  } else if (curMedia === MediaResolution.MEDIA_RESOLUTION_MEDIUM) {
                    curMedia = MediaResolution.MEDIA_RESOLUTION_LOW;
                    degraded = true;
                  }
                }
                if (!degraded || attempt >= 7) throw err;
              }
            }
          }

          let text = "";
          for await (const chunk of streamResp) {
            if (req.signal?.aborted) break;
            const piece = chunk.text ?? "";
            if (!piece) continue;
            text += piece;
            options.onDelta?.(text);
          }
          return text;
        };

        // PASS 1 — observasi video/audio murni tanpa skrip (fileData WAJIB sebelum prompt teks).
        safeSend({
          type: "progress",
          stage: "pass1",
          message: "Tahap 1/2: Menyusun transkrip audio & visual...",
          chars: 0,
        });
        const pass1ThinkingLevel = resolveThinkingLevel(modelSpec, "rubric");
        const pass1Processing = supportsVideoProcessing(modelSpec.apiModel)
          ? resolveVideoProcessingMode(durationSeconds)
          : undefined;
        const pass1VideoPart = createPartFromUri(fileUri, mimeType);
        const pass1StartedAt = Date.now();
        let pass1Text = "";
        try {
          pass1Text = (
            await streamPass({
              contents: [pass1VideoPart, pass1Prompt],
              mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
              thinkingLevel: pass1ThinkingLevel,
              processing: pass1Processing,
              temperature: 0.1,
            })
          ).trim();
        } finally {
          logEvalTimer("Server Pass 1", pass1StartedAt);
        }

        if (!pass1Text) {
          throw new Error("empty_response: Tahap 1 (observasi video) tidak menghasilkan transkrip.");
        }

        // PASS 2 — audit skrip berbasis teks saja (observasi Pass 1 + panduan resmi).
        safeSend({
          type: "progress",
          stage: "pass2",
          message: "Tahap 2/2: Mengaudit kesesuaian skrip...",
          chars: 0,
        });

        let lastProgressSentAt = 0;
        const pass2Prompt = buildPass2AuditPrompt(pass1Text, userPrompt, {
          durationSeconds,
          compact: compactRetry,
        });

        const pass2StartedAt = Date.now();
        let fullText = "";
        try {
          fullText = await streamPass({
            contents: [{ role: "user", parts: [{ text: pass2Prompt }] }],
            systemInstruction,
            // Rubrik inti: HIGH pada gemini-4-hydrogen (bukan xhigh), LOW saat compact retry.
            thinkingLevel: resolveThinkingLevel(
              modelSpec,
              "rubric",
              compactRetry,
              thinkingLevelOverride
            ),
            responseMimeType: "application/json",
            responseJsonSchema: PASS2_RESPONSE_SCHEMA,
            temperature: 0.1,
            onDelta: (text) => {
              const now = Date.now();
              if (now - lastProgressSentAt >= 1800) {
                lastProgressSentAt = now;
                safeSend({ type: "progress", stage: "pass2", chars: text.length });
              }
            },
          });
        } finally {
          logEvalTimer("Server Pass 2", pass2StartedAt);
        }

        const trimmed = fullText.trim();
        if (!trimmed) {
          safeSend({
            type: "error",
            code: "empty_response",
            status: 502,
            error: "empty_response: Gemini tidak mengembalikan teks evaluasi.",
          });
        } else if (!isValidEvalJsonResponse(trimmed)) {
          safeSend({
            type: "error",
            code: "truncated_json",
            status: 502,
            error: "truncated_json: Hasil JSON dari AI terpotong karena respons terlalu panjang.",
          });
        } else {
          safeSend({
            type: "result",
            rawText: trimmed,
            usedModel: modelSpec.presetId,
          });
        }
      } catch (err) {
        const status = getHttpStatusFromError(err) || 500;
        const errCode =
          err && typeof err === "object" && typeof (err as Record<string, unknown>).code === "string"
            ? ((err as Record<string, unknown>).code as string)
            : undefined;
        safeSend({
          type: "error",
          status,
          ...(errCode ? { code: errCode } : {}),
          error: maskServerError(err, "Kesalahan analisis AI.", apiKey),
        });
      } finally {
        clearInterval(heartbeat);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // ignore already closed
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
