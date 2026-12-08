import {
  GoogleGenAI,
  MediaResolution,
  ThinkingLevel,
  createPartFromUri,
} from "@google/genai/web";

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
    { "time": "MM:SS", "role": "Peran", "text": "(Catatan gestur jika ada) \\"Dialog\\"" }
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
- DILARANG KERAS memasukkan masalah artikulasi, pelafalan, atau suara kurang jelas ke dalam "whatsappLines".

ATURAN KHUSUS VIDEO PANJANG (>3 MENIT / 5–15 MENIT):
- Tetap tonton dan audit seluruh video dari awal (00:00) hingga akhir tanpa melewatkan temuan penting.
- Pada array "transcript", rangkum menjadi maksimal 25–30 momen/dialog kunci yang merata dari awal sampai akhir (jangan menyalin kalimat basa-basi berulang agar JSON tetap lengkap dan tidak terpotong).
- Pastikan seluruh JSON valid dan lengkap ditutup dengan kurung kurawal penutup.`;

export const VOCAL_ISOLATION_INSTRUCTION = `

ATURAN TAMBAHAN FOKUS SUARA PESERTA (SARING SUARA ADZAN & KEBISINGAN LATAR):
- Abaikan Suara Latar & Adzan: Fokuskan pendengaran sepenuhnya hanya pada suara percakapan langsung antara petugas BRI (Satpam/Teller/CS/UB) dan nasabah yang ada di dalam layar. Abaikan sepenuhnya suara adzan, pengeras suara masjid, pengumuman ruangan, suara kendaraan, atau obrolan orang di luar kamera.
- Konfirmasi Visual Gerak Bibir (Lip-Sync): Apabila di detik tertentu suara adzan atau kebisingan terdengar cukup keras menutupi audio, perhatikan gerakan bibir, ekspresi wajah, dan gestur tangan peserta di video. Jika gerak bibir dan gestur peserta jelas menunjukkan ia tetap mengucapkan salam, menyebut nama/KTP, atau menjelaskan prosedur sesuai skrip dengan lancar, nyatakan dialog tersebut TERUCAP / SESUAI dan JANGAN PERNAH menandai sebagai kesalahan maupun menyuruh peserta mengulang video hanya karena tertutup suara adzan/latar.`;

export const MODEL_CHAIN = [
  {
    presetId: "gemini-4-hydrogen",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    thinkingLevel: ThinkingLevel.MEDIUM,
  },
  {
    presetId: "gemini-4-hydrogen-fast",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Cepat)",
    thinkingLevel: ThinkingLevel.LOW,
  },
  {
    presetId: "gemini-3.1-flash-lite",
    apiModel: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash Lite",
    thinkingLevel: undefined,
  },
] as const;

export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
// 2 MiB: kelipatan persis 256 KiB untuk Google Resumable Upload dan aman di bawah limit 4.5 MB Vercel.
export const STATELESS_CHUNK_BYTES = 2 * 1024 * 1024;
const GEMINI_UPLOAD_PREFIX = "https://generativelanguage.googleapis.com/upload/";
const GEMINI_FILE_NAME_REGEX = /^files\/[a-zA-Z0-9._-]+$/;
const GEMINI_FILE_URI_PREFIX = "https://generativelanguage.googleapis.com/";

function getEnvApiKey(): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.GEMINI_API_KEY?.trim() || undefined;
}

function resolveRequestApiKey(req: Request): string | undefined {
  const custom = req.headers.get("x-gemini-api-key")?.trim();
  if (custom) return custom;
  return getEnvApiKey();
}

function getGeminiClient(apiKeyOverride?: string): GoogleGenAI {
  const apiKey = apiKeyOverride?.trim() || getEnvApiKey();
  if (!apiKey) {
    throw new Error(
      "API Key Gemini belum diisi. Masukkan API Key Anda di halaman awal atau menu Settings > Konfigurasi API Key."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 300_000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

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

export function buildFallbackChain(initialModel: string): Array<(typeof MODEL_CHAIN)[number]> {
  const idx = MODEL_CHAIN.findIndex((m) => m.presetId === initialModel);
  if (idx === -1) return [...MODEL_CHAIN];
  return MODEL_CHAIN.slice(idx);
}

export function validateGeminiFileName(name: string): boolean {
  return GEMINI_FILE_NAME_REGEX.test(name);
}

export function validateGeminiFileUri(uri: string): boolean {
  if (!uri.startsWith(GEMINI_FILE_URI_PREFIX)) return false;
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "https:" && parsed.hostname === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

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

function getHttpStatusFromError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record.status === "number") return record.status;
  if (typeof record.code === "number") return record.code;
  const msg = typeof record.message === "string" ? record.message : "";
  const match = msg.match(/\b(400|401|403|404|408|413|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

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

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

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
    const startRes = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(Math.round(totalSize)),
          "X-Goog-Upload-Header-Content-Type": mimeType,
        },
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
          error: `Gagal memulai sesi unggah Gemini (${startRes.status}): ${errText.slice(0, 140)}`,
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
    const msg = err instanceof Error ? err.message : "Gagal menghubungi server Gemini.";
    return jsonResponse({ error: msg }, 502);
  }
}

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
          error: `Gagal mengirim potongan video ke Gemini (${upstreamRes.status}): ${errText.slice(0, 140)}`,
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
    const msg = err instanceof Error ? err.message : "Koneksi ke Gemini terputus saat unggah.";
    return jsonResponse({ error: msg }, 502);
  }
}

export async function handleFileStatus(req: Request): Promise<Response> {
  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const url = new URL(req.url);
  const name = (url.searchParams.get("name") || "").trim();
  if (!validateGeminiFileName(name)) {
    return jsonResponse({ error: "Nama file Gemini tidak valid." }, 400);
  }

  try {
    const ai = getGeminiClient(resolveRequestApiKey(req));
    const file = await ai.files.get({ name });
    return jsonResponse({
      name: file.name,
      uri: file.uri,
      mimeType: file.mimeType,
      state: file.state,
    });
  } catch (err) {
    const status = getHttpStatusFromError(err) || 502;
    const msg = err instanceof Error ? err.message : "Gagal memeriksa status file video.";
    return jsonResponse({ error: msg }, status);
  }
}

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

  try {
    const ai = getGeminiClient(resolveRequestApiKey(req));
    await ai.files.delete({ name });
  } catch {
    // Ignore cleanup errors
  }
  return jsonResponse({ ok: true });
}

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
  } = {};

  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "Format permintaan analisis tidak valid." }, 400);
  }

  const fileUri = typeof body.fileUri === "string" ? body.fileUri.trim() : "";
  const mimeType = typeof body.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "video/mp4";
  const modelPresetId =
    typeof body.modelPresetId === "string" ? body.modelPresetId.trim() : "gemini-4-hydrogen";
  const userPrompt = typeof body.userPrompt === "string" ? body.userPrompt : "";
  const isolateVoice = body.isolateVoice === true || body.isolateVoice === "true";
  const compactRetry = body.compactRetry === true || body.compactRetry === "true";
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

  const systemInstruction = isolateVoice
    ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
    : SYSTEM_INSTRUCTION_V6;

  let effectivePrompt =
    durationSeconds && durationSeconds >= 480
      ? `${userPrompt}\n\n[CATATAN VIDEO SANGAT PANJANG (${Math.round(durationSeconds / 60)} menit): Rangkum array "transcript" menjadi maksimal 20 baris momen paling penting secara merata dari awal sampai akhir agar seluruh JSON selesai cepat dan utuh tanpa terpotong.]`
      : durationSeconds && durationSeconds >= 180
        ? `${userPrompt}\n\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Rangkum array "transcript" menjadi maksimal 25 baris momen utama secara merata agar seluruh JSON selesai utuh.]`
        : userPrompt;

  if (compactRetry) {
    effectivePrompt = `${effectivePrompt}\n\n[PENTING: Buat "transcript" sangat ringkas maksimal 15 poin saja dan "fullReport" ringkas maksimal 3 paragraf agar JSON tidak terpotong.]`;
  }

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
        const config: Record<string, unknown> = {
          systemInstruction,
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
          responseMimeType: "application/json",
          abortSignal: req.signal,
        };

        if (modelSpec.thinkingLevel) {
          config.thinkingConfig = {
            thinkingLevel: compactRetry ? ThinkingLevel.LOW : modelSpec.thinkingLevel,
          };
        }

        const streamResp = await ai.models.generateContentStream({
          model: modelSpec.apiModel,
          contents: [createPartFromUri(fileUri, mimeType), effectivePrompt],
          config,
        });

        let fullText = "";
        let lastProgressSentAt = 0;

        for await (const chunk of streamResp) {
          if (req.signal?.aborted) break;
          const piece = chunk.text ?? "";
          if (piece) {
            fullText += piece;
            const now = Date.now();
            if (now - lastProgressSentAt >= 1800) {
              lastProgressSentAt = now;
              safeSend({ type: "progress", chars: fullText.length });
            }
          }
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
        const msg = err instanceof Error ? err.message : String(err || "Kesalahan analisis AI.");
        safeSend({
          type: "error",
          status,
          error: msg,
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
