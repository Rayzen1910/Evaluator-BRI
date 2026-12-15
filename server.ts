import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import { GoogleGenAI, MediaResolution, ThinkingLevel, createPartFromUri } from "@google/genai";
import {
  isValidPushEndpointUrl,
  PUSH_REMINDER_PAYLOAD,
  validatePushSubscriptionInput,
} from "./src/lib/pushSchedule";
import {
  getVapidPublicKey,
  hasOneSignalServerConfig,
  hasPushSubscription,
  removePushSubscriptionByEndpoint,
  sendOneSignalNotification,
  sendPushNotificationToSubscription,
  startWeeklyPushScheduler,
  upsertPushSubscription,
} from "./src/lib/pushService";
import {
  handleAnalyzeStream,
  handleFileDelete,
  handleFileStatus,
  handleUploadChunk,
  handleUploadInit,
} from "./src/lib/evaluateHandlers";
import { handleDeepgramTranscribe } from "./api/deepgram/transcribe";

const PORT = 3000;
const app = express();

const MAX_WEB_HANDLER_BYTES = 10 * 1024 * 1024;

function mountWebHandler(
  method: "get" | "post",
  routePath: string,
  handler: (req: globalThis.Request) => Promise<globalThis.Response>
): void {
  app[method](routePath, async (req: Request, res: Response) => {
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      if (req.method !== "GET" && req.method !== "HEAD") {
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > MAX_WEB_HANDLER_BYTES) {
            res.status(413).json({ error: "Ukuran permintaan melebihi batas maksimum 10 MB." });
            return;
          }
          chunks.push(buf);
        }
      }

      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (val === undefined) continue;
        if (Array.isArray(val)) {
          val.forEach((v) => headers.append(key, v));
        } else {
          headers.set(key, val);
        }
      }

      const fullUrl = `http://${req.headers.host || "localhost:3000"}${req.originalUrl}`;
      const bodyBuffer = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const webReq = new globalThis.Request(fullUrl, {
        method: req.method,
        headers,
        body: bodyBuffer ? new Uint8Array(bodyBuffer) : undefined,
        signal: abortController.signal,
      });

      const webRes = await handler(webReq);
      res.status(webRes.status);
      webRes.headers.forEach((val, key) => {
        const lower = key.toLowerCase();
        if (lower === "transfer-encoding" || lower === "connection") return;
        res.setHeader(key, val);
      });
      if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === "function") {
        (res as unknown as { flushHeaders: () => void }).flushHeaders();
      }

      if (!webRes.body) {
        res.end();
        return;
      }

      const reader = webRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(Buffer.from(value));
          const maybeFlush = (res as unknown as { flush?: () => void }).flush;
          if (typeof maybeFlush === "function") maybeFlush.call(res);
        }
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : "Kesalahan internal server.";
        res.status(500).json({ error: msg });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
}

mountWebHandler("post", "/api/evaluate/upload-init", handleUploadInit);
mountWebHandler("post", "/api/evaluate/upload-chunk", handleUploadChunk);
mountWebHandler("get", "/api/evaluate/file-status", handleFileStatus);
mountWebHandler("post", "/api/evaluate/analyze", handleAnalyzeStream);
mountWebHandler("post", "/api/evaluate/file-delete", handleFileDelete);
mountWebHandler("post", "/api/deepgram/transcribe", handleDeepgramTranscribe);

app.use(express.json({ limit: "10mb" }));

const SYSTEM_INSTRUCTION_V6 = `Anda adalah "evaluator-roleplay-bri-v6", Evaluator Senior Quality Assurance & Service Excellence Bank Rakyat Indonesia (BRI).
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

const VOCAL_ISOLATION_INSTRUCTION = `

ATURAN TAMBAHAN FOKUS SUARA PESERTA (SARING SUARA ADZAN & KEBISINGAN LATAR):
- Abaikan Suara Latar & Adzan: Fokuskan pendengaran sepenuhnya hanya pada suara percakapan langsung antara petugas BRI (Satpam/Teller/CS/UB) dan nasabah yang ada di dalam layar. Abaikan sepenuhnya suara adzan, pengeras suara masjid, pengumuman ruangan, suara kendaraan, atau obrolan orang di luar kamera.
- Konfirmasi Visual Gerak Bibir (Lip-Sync): Apabila di detik tertentu suara adzan atau kebisingan terdengar cukup keras menutupi audio, perhatikan gerakan bibir, ekspresi wajah, dan gestur tangan peserta di video. Jika gerak bibir dan gestur peserta jelas menunjukkan ia tetap mengucapkan salam, menyebut nama/KTP, atau menjelaskan prosedur sesuai skrip dengan lancar, nyatakan dialog tersebut TERUCAP / SESUAI dan JANGAN PERNAH menandai sebagai kesalahan maupun menyuruh peserta mengulang video hanya karena tertutup suara adzan/latar.`;

const MODEL_CHAIN = [
  {
    presetId: "gemini-4-hydrogen",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    thinkingLevel: ThinkingLevel.MEDIUM
  },
  {
    presetId: "gemini-4-hydrogen-fast",
    apiModel: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Cepat)",
    thinkingLevel: ThinkingLevel.LOW
  },
  {
    presetId: "gemini-3.8-flash",
    apiModel: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    thinkingLevel: ThinkingLevel.LOW
  },
  {
    presetId: "gemini-3.6-flash",
    apiModel: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    thinkingLevel: undefined
  }
] as const;

interface JobRecord {
  id: string;
  status: "uploading" | "analyzing" | "fallback" | "done" | "error";
  statusText: string;
  progress: number;
  usedModel?: string;
  didFallback?: boolean;
  rawText?: string;
  error?: string;
  createdAt: number;
  aborted: boolean;
}

const jobs = new Map<string, JobRecord>();

interface ChunkUploadSession {
  uploadId: string;
  originalFilename: string;
  mimeType: string;
  totalSize: number;
  totalChunks: number;
  partsDir: string;
  receivedChunks: Set<number>;
  receivedBytes: number;
  createdAt: number;
}

const chunkUploads = new Map<string, ChunkUploadSession>();
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanupPartsDir(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup failure
  }
}

setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt < cutoff) {
      jobs.delete(id);
    }
  }
  for (const [uploadId, session] of chunkUploads.entries()) {
    if (session.createdAt < cutoff) {
      cleanupPartsDir(session.partsDir);
      chunkUploads.delete(uploadId);
    }
  }
}, 10 * 60 * 1000).unref();

const uploadDir = path.join(os.tmpdir(), "bri-roleplay-uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(path.basename(file.originalname || "")) || ".mp4";
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
    }
  }),
  limits: {
    fileSize: MAX_VIDEO_BYTES
  }
});

const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024
  }
});

function inferVideoMimeType(filename: string, providedMime?: string): string {
  if (providedMime && providedMime.startsWith("video/")) {
    return providedMime;
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".avi")) return "video/x-msvideo";
  return "video/mp4";
}

function resolveRequestApiKey(req: Request): string | undefined {
  const raw = req.headers["x-gemini-api-key"];
  if (Array.isArray(raw)) {
    return raw[0]?.trim() || undefined;
  }
  return typeof raw === "string" ? raw.trim() || undefined : undefined;
}

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!apiKey) {
    throw new Error("API Key Gemini belum diisi.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 300_000,
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}

function buildFallbackChain(initialModel: string): Array<(typeof MODEL_CHAIN)[number]> {
  const idx = MODEL_CHAIN.findIndex((m) => m.presetId === initialModel);
  if (idx === -1) return [...MODEL_CHAIN];
  return MODEL_CHAIN.slice(idx);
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

function isRetryableEvaluationError(err: unknown, status?: number): boolean {
  if (status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err || "")).toLowerCase();
  return (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("deadline") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed") ||
    msg.includes("socket") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("truncated_json") ||
    msg.includes("empty_response")
  );
}

function isValidEvalJsonResponse(rawText: string): boolean {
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
      // try next
    }
  }
  return false;
}

async function delayWithAbort(ms: number, jobId: string): Promise<void> {
  const job = jobs.get(jobId);
  if (!job || job.aborted) {
    throw new Error("Analisis dihentikan oleh pengguna.");
  }
  await new Promise((r) => setTimeout(r, ms));
  const after = jobs.get(jobId);
  if (!after || after.aborted) {
    throw new Error("Analisis dihentikan oleh pengguna.");
  }
}

async function processEvaluationJob(params: {
  jobId: string;
  tempFilePath: string;
  originalFilename: string;
  mimeType: string;
  initialModel: string;
  userPrompt: string;
  isolateVoice: boolean;
  durationSeconds?: number;
  apiKey: string;
}): Promise<void> {
  const {
    jobId,
    tempFilePath,
    originalFilename,
    mimeType,
    initialModel,
    userPrompt,
    isolateVoice,
    durationSeconds,
    apiKey
  } = params;

  const updateJob = (patch: Partial<JobRecord>) => {
    const existing = jobs.get(jobId);
    if (existing) {
      jobs.set(jobId, { ...existing, ...patch });
    }
  };

  let uploadedGeminiFileName: string | undefined;
  let ai: GoogleGenAI | undefined;

  try {
    ai = getGeminiClient(apiKey);

    updateJob({
      status: "uploading",
      statusText: "Mengunggah video ke Gemini...",
      progress: 40
    });

    const uploadedFile = await ai.files.upload({
      file: tempFilePath,
      config: {
        mimeType,
        displayName: originalFilename
      }
    });
    uploadedGeminiFileName = uploadedFile.name;

    let currentFile = uploadedFile;
    let attempts = 0;
    while (currentFile.state === "PROCESSING") {
      if (++attempts > 160) {
        throw new Error("Waktu tunggu pemrosesan video di Gemini habis (>8 menit).");
      }
      updateJob({
        status: "uploading",
        statusText: "Memproses Video di Gemini...",
        progress: Math.min(85, 45 + Math.round(attempts * 0.5))
      });
      await delayWithAbort(3000, jobId);
      currentFile = await ai.files.get({ name: currentFile.name! });
    }

    if (currentFile.state === "FAILED") {
      throw new Error("Pemrosesan file video di server Gemini gagal. Coba kompres atau ekspor ulang ke .mp4.");
    }
    if (!currentFile.uri) {
      throw new Error("URI file video Gemini tidak ditemukan.");
    }

    const systemInstruction = isolateVoice
      ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
      : SYSTEM_INSTRUCTION_V6;

    const effectivePrompt =
      durationSeconds && durationSeconds >= 180
        ? `${userPrompt}\n\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Rangkum array "transcript" menjadi maksimal 25 baris momen utama secara merata agar seluruh JSON selesai utuh.]`
        : userPrompt;

    const chain = buildFallbackChain(initialModel);
    let lastErrorMessage = "";

    for (let i = 0; i < chain.length; i++) {
      const currentJob = jobs.get(jobId);
      if (!currentJob || currentJob.aborted) {
        throw new Error("Analisis dihentikan oleh pengguna.");
      }

      const model = chain[i];
      const isFallbackStep = i > 0;

      updateJob({
        status: isFallbackStep ? "fallback" : "analyzing",
        statusText: isFallbackStep ? `Fallback ke ${model.label}...` : `Menganalisis (${model.label})...`,
        progress: 90,
        usedModel: model.presetId,
        didFallback: isFallbackStep
      });

      const invokeModel = async (compactRetry = false): Promise<string> => {
        const promptToSend = compactRetry
          ? `${effectivePrompt}\n\n[PENTING: Buat "transcript" sangat ringkas maksimal 15 poin saja dan "fullReport" ringkas maksimal 3 paragraf agar JSON tidak terpotong.]`
          : effectivePrompt;

        const config: Record<string, unknown> = {
          systemInstruction,
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
          responseMimeType: "application/json"
        };

        if (model.thinkingLevel) {
          config.thinkingConfig = {
            thinkingLevel: compactRetry ? ThinkingLevel.LOW : model.thinkingLevel
          };
        }

        const response = await ai!.models.generateContent({
          model: model.apiModel,
          contents: [
            createPartFromUri(currentFile.uri!, currentFile.mimeType || mimeType),
            promptToSend
          ],
          config
        });

        const rawText = (response.text ?? "").trim();
        if (!rawText) {
          throw new Error("empty_response: Gemini tidak mengembalikan teks evaluasi.");
        }
        if (!isValidEvalJsonResponse(rawText)) {
          throw new Error("truncated_json: Hasil JSON dari AI terpotong karena respons terlalu panjang.");
        }
        return rawText;
      };

      const invokeWithBackoff = async (compactRetry = false): Promise<string> => {
        const backoffDelaysSec = [5, 10, 20];
        for (let attempt = 0; ; attempt++) {
          const currentJob = jobs.get(jobId);
          if (!currentJob || currentJob.aborted) {
            throw new Error("Analisis dihentikan oleh pengguna.");
          }
          try {
            return await invokeModel(compactRetry);
          } catch (err) {
            const status = getHttpStatusFromError(err);
            if (status === 400 || status === 401 || status === 403) {
              throw err;
            }
            const rawMsg = err instanceof Error ? err.message : String(err || "");
            const isDailyLimit = /daily|per[\s_-]*day|rpd|day[\s_-]*limit|limit harian/i.test(rawMsg);
            if (
              !isDailyLimit &&
              (status === 503 || status === 429 || status === 500) &&
              attempt < backoffDelaysSec.length
            ) {
              const waitSec = backoffDelaysSec[attempt];
              const reason =
                status === 429
                  ? "Kuota penuh (429)"
                  : status === 500
                    ? "Gangguan server (500)"
                    : "Server sibuk (503)";
              for (let sec = waitSec; sec >= 1; sec--) {
                updateJob({
                  status: isFallbackStep ? "fallback" : "analyzing",
                  statusText: `${reason}, mencoba ulang otomatis (${attempt + 1}/3) dalam ${sec} dtk...`,
                  progress: 90
                });
                await delayWithAbort(1000, jobId);
              }
              updateJob({
                status: isFallbackStep ? "fallback" : "analyzing",
                statusText: `Mencoba ulang ${model.label} (${attempt + 1}/3)...`,
                progress: 90
              });
              continue;
            }
            throw err;
          }
        }
      };

      try {
        const rawText = await invokeWithBackoff(false);
        updateJob({
          status: "done",
          statusText: "Selesai",
          progress: 100,
          usedModel: model.presetId,
          didFallback: isFallbackStep,
          rawText
        });
        return;
      } catch (err) {
        console.error(`[Evaluator] Model ${model.presetId} attempt error:`, err);
        const status = getHttpStatusFromError(err);
        if (status === 400 || status === 401 || status === 403) {
          throw new Error(
            `Akses API ditolak atau konfigurasi tidak valid (Error ${status}). Periksa API Key Gemini di Pengaturan.`
          );
        }

        const rawMsg = err instanceof Error ? err.message : String(err);

        if (rawMsg.includes("truncated_json") || rawMsg.includes("empty_response")) {
          lastErrorMessage = `Output ${model.label} terpotong/kosong pada video panjang.`;
          try {
            updateJob({
              status: "fallback",
              statusText: `Meringkas output ${model.label}...`,
              progress: 92
            });
            const compactText = await invokeModel(true);
            updateJob({
              status: "done",
              statusText: "Selesai",
              progress: 100,
              usedModel: model.presetId,
              didFallback: isFallbackStep,
              rawText: compactText
            });
            return;
          } catch (compactErr) {
            console.error(`[Evaluator] Compact retry on ${model.presetId} failed:`, compactErr);
            if (i < chain.length - 1) {
              continue;
            }
          }
        }

        if (isRetryableEvaluationError(err, status)) {
          lastErrorMessage =
            status === 429 || status === 503
              ? `Model ${model.label} sedang sibuk / kuota penuh (${status}).`
              : `Koneksi/waktu analisis ${model.label} terputus (${status || "timeout"}).`;
          if (i < chain.length - 1) {
            continue;
          }

          const cooldownSec = status === 429 || status === 503 ? 60 : 8;
          for (let sec = cooldownSec; sec > 0; sec--) {
            updateJob({
              status: "fallback",
              statusText:
                cooldownSec > 10
                  ? `Kuota penuh (${status}), cooldown ${sec} dtk...`
                  : `Koneksi sibuk, mencoba ulang ${sec} dtk...`,
              progress: 90
            });
            await delayWithAbort(1000, jobId);
          }

          updateJob({
            status: "fallback",
            statusText: `Mencoba ulang ${model.label}...`,
            progress: 95
          });

          const retryText = await invokeModel(true);
          updateJob({
            status: "done",
            statusText: "Selesai",
            progress: 100,
            usedModel: model.presetId,
            didFallback: true,
            rawText: retryText
          });
          return;
        }

        throw err;
      }
    }

    throw new Error(lastErrorMessage || "Gagal mengevaluasi video.");
  } catch (err) {
    console.error("[Evaluator] Job failed:", err);
    const message = err instanceof Error ? err.message : "Terjadi kesalahan saat mengevaluasi video.";
    updateJob({
      status: "error",
      statusText: "Gagal",
      error: message
    });
  } finally {
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    } catch {
      // ignore temp cleanup failure
    }
    if (ai && uploadedGeminiFileName) {
      try {
        await ai.files.delete({ name: uploadedGeminiFileName });
      } catch {
        // ignore remote cleanup failure
      }
    }
  }
}

app.post("/api/evaluate/chunk-init", (req: Request, res: Response) => {
  const rawName = typeof req.body?.filename === "string" ? path.basename(req.body.filename) : "video.mp4";
  const mimeType = inferVideoMimeType(
    rawName,
    typeof req.body?.mimeType === "string" ? req.body.mimeType : undefined
  );
  const totalSize = Number(req.body?.totalSize ?? 0);
  const totalChunks = Number(req.body?.totalChunks ?? 0);

  if (!Number.isFinite(totalSize) || totalSize <= 0 || totalSize > MAX_VIDEO_BYTES) {
    res.status(400).json({ error: "Ukuran video harus antara 1 byte hingga 500 MB." });
    return;
  }
  if (!Number.isInteger(totalChunks) || totalChunks <= 0 || totalChunks > 250) {
    res.status(400).json({ error: "Jumlah bagian unggahan video tidak valid." });
    return;
  }

  if (!resolveRequestApiKey(req)) {
    res.status(401).json({ error: "API Key Gemini belum diisi." });
    return;
  }

  const uploadId = crypto.randomUUID();
  const partsDir = path.join(uploadDir, `${uploadId}.parts`);
  fs.mkdirSync(partsDir, { recursive: true });

  chunkUploads.set(uploadId, {
    uploadId,
    originalFilename: rawName || "video.mp4",
    mimeType,
    totalSize,
    totalChunks,
    partsDir,
    receivedChunks: new Set<number>(),
    receivedBytes: 0,
    createdAt: Date.now()
  });

  res.json({ uploadId });
});

app.post("/api/evaluate/chunk/:uploadId", chunkUpload.single("chunk"), (req: Request, res: Response) => {
  const uploadId = String(req.params.uploadId || "");
  if (!UUID_REGEX.test(uploadId)) {
    res.status(400).json({ error: "ID unggahan tidak valid." });
    return;
  }

  const session = chunkUploads.get(uploadId);
  if (!session) {
    res.status(404).json({ error: "Sesi unggahan tidak ditemukan atau sudah kedaluwarsa." });
    return;
  }

  const chunkIndex = Number(req.body?.chunkIndex);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
    res.status(400).json({ error: "Indeks bagian video tidak valid." });
    return;
  }

  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    res.status(400).json({ error: "Data bagian video kosong." });
    return;
  }

  const partPath = path.join(session.partsDir, `part-${String(chunkIndex).padStart(5, "0")}`);
  if (!session.receivedChunks.has(chunkIndex)) {
    if (session.receivedBytes + req.file.buffer.length > MAX_VIDEO_BYTES) {
      cleanupPartsDir(session.partsDir);
      chunkUploads.delete(uploadId);
      res.status(413).json({ error: "Total ukuran video melebihi batas maksimum 500 MB." });
      return;
    }
    session.receivedBytes += req.file.buffer.length;
    session.receivedChunks.add(chunkIndex);
  }

  fs.writeFileSync(partPath, req.file.buffer);
  res.json({ ok: true, received: session.receivedChunks.size, total: session.totalChunks });
});

app.post("/api/evaluate/chunk-complete/:uploadId", (req: Request, res: Response) => {
  const uploadId = String(req.params.uploadId || "");
  if (!UUID_REGEX.test(uploadId)) {
    res.status(400).json({ error: "ID unggahan tidak valid." });
    return;
  }

  const session = chunkUploads.get(uploadId);
  if (!session) {
    res.status(404).json({ error: "Sesi unggahan tidak ditemukan atau sudah kedaluwarsa." });
    return;
  }

  const apiKey = resolveRequestApiKey(req);
  if (!apiKey) {
    res.status(401).json({ error: "API Key Gemini belum diisi." });
    return;
  }

  if (session.receivedChunks.size !== session.totalChunks) {
    res.status(400).json({
      error: `Bagian video belum lengkap (${session.receivedChunks.size}/${session.totalChunks}).`
    });
    return;
  }

  const initialModel =
    typeof req.body?.initialModel === "string" ? req.body.initialModel : "gemini-4-hydrogen";
  const userPrompt = typeof req.body?.userPrompt === "string" ? req.body.userPrompt : "";
  const isolateVoice = req.body?.isolateVoice === true || req.body?.isolateVoice === "true";
  const rawDur = Number(req.body?.durationSeconds);
  const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined;

  if (!userPrompt.trim()) {
    cleanupPartsDir(session.partsDir);
    chunkUploads.delete(uploadId);
    res.status(400).json({ error: "Panduan roleplay wajib disertakan." });
    return;
  }

  const ext = path.extname(session.originalFilename) || ".mp4";
  const assembledPath = path.join(uploadDir, `${uploadId}${ext}`);

  try {
    const fd = fs.openSync(assembledPath, "w");
    try {
      for (let i = 0; i < session.totalChunks; i++) {
        const partPath = path.join(session.partsDir, `part-${String(i).padStart(5, "0")}`);
        const buf = fs.readFileSync(partPath);
        fs.writeSync(fd, buf);
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    cleanupPartsDir(session.partsDir);
    chunkUploads.delete(uploadId);
    if (fs.existsSync(assembledPath)) {
      fs.unlinkSync(assembledPath);
    }
    const msg = err instanceof Error ? err.message : "Gagal menyatukan bagian video.";
    res.status(500).json({ error: msg });
    return;
  }

  cleanupPartsDir(session.partsDir);
  chunkUploads.delete(uploadId);

  const jobId = crypto.randomUUID();
  jobs.set(jobId, {
    id: jobId,
    status: "uploading",
    statusText: "Mengunggah video ke Gemini...",
    progress: 38,
    createdAt: Date.now(),
    aborted: false
  });

  void processEvaluationJob({
    jobId,
    tempFilePath: assembledPath,
    originalFilename: session.originalFilename,
    mimeType: session.mimeType,
    initialModel,
    userPrompt,
    isolateVoice,
    durationSeconds,
    apiKey
  });

  res.json({ jobId });
});

app.post("/api/evaluate/start", upload.single("video"), (req: Request, res: Response) => {
  try {
    const apiKey = resolveRequestApiKey(req);
    if (!apiKey) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      res.status(401).json({ error: "API Key Gemini belum diisi." });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "File video wajib dilampirkan." });
      return;
    }

    const initialModel =
      typeof req.body?.initialModel === "string" ? req.body.initialModel : "gemini-4-hydrogen";
    const userPrompt = typeof req.body?.userPrompt === "string" ? req.body.userPrompt : "";
    const isolateVoice = req.body?.isolateVoice === "true" || req.body?.isolateVoice === true;
    const rawDur = Number(req.body?.durationSeconds);
    const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined;

    if (!userPrompt.trim()) {
      if (fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      res.status(400).json({ error: "Panduan roleplay wajib disertakan." });
      return;
    }

    const jobId = crypto.randomUUID();
    jobs.set(jobId, {
      id: jobId,
      status: "uploading",
      statusText: "Mengunggah Video...",
      progress: 30,
      createdAt: Date.now(),
      aborted: false
    });

    const mimeType = inferVideoMimeType(req.file.originalname, req.file.mimetype);

    void processEvaluationJob({
      jobId,
      tempFilePath: req.file.path,
      originalFilename: req.file.originalname,
      mimeType,
      initialModel,
      userPrompt,
      isolateVoice,
      durationSeconds,
      apiKey
    });

    res.json({ jobId });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal memulai evaluasi video.";
    res.status(500).json({ error: message });
  }
});

app.get("/api/evaluate/status/:jobId", (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || "");
  const job = jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: "Sesi evaluasi tidak ditemukan atau sudah kedaluwarsa." });
    return;
  }
  res.json({
    id: job.id,
    status: job.status,
    statusText: job.statusText,
    progress: job.progress,
    usedModel: job.usedModel,
    didFallback: job.didFallback,
    rawText: job.rawText,
    error: job.error
  });
});

app.post("/api/evaluate/cancel/:jobId", (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || "");
  const job = jobs.get(jobId);
  if (job) {
    job.aborted = true;
    job.status = "error";
    job.statusText = "Dihentikan";
    job.error = "Analisis dihentikan oleh pengguna.";
  }
  res.json({ ok: true });
});

app.get("/api/push/vapid-public-key", (_req: Request, res: Response) => {
  try {
    res.json({ publicKey: getVapidPublicKey() });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal menyiapkan kunci Web Push.";
    res.status(500).json({ error: message });
  }
});

app.post("/api/push/status", (req: Request, res: Response) => {
  const endpoint = req.body?.endpoint;
  if (!isValidPushEndpointUrl(endpoint)) {
    res.status(400).json({ error: "Endpoint push tidak valid." });
    return;
  }
  res.json({ subscribed: hasPushSubscription(endpoint) });
});

app.post("/api/push/subscribe", (req: Request, res: Response) => {
  const subscription = validatePushSubscriptionInput(req.body?.subscription);
  if (!subscription) {
    res.status(400).json({ error: "Data langganan push tidak valid." });
    return;
  }
  const reminderEnabled = req.body?.reminderEnabled !== false;
  const { id } = upsertPushSubscription(subscription, reminderEnabled);
  res.json({ ok: true, id });
});

app.post("/api/push/unsubscribe", (req: Request, res: Response) => {
  const endpoint = req.body?.endpoint;
  if (!isValidPushEndpointUrl(endpoint)) {
    res.status(400).json({ error: "Endpoint push tidak valid." });
    return;
  }
  removePushSubscriptionByEndpoint(endpoint);
  res.json({ ok: true });
});

app.post("/api/push/test", async (req: Request, res: Response) => {
  const subscription = validatePushSubscriptionInput(req.body?.subscription);
  if (!subscription) {
    res.status(400).json({ error: "Langganan push perangkat tidak valid." });
    return;
  }

  const rawDelay = Number(req.body?.delaySeconds ?? 0);
  const delaySeconds = Number.isFinite(rawDelay)
    ? Math.max(0, Math.min(15, Math.round(rawDelay)))
    : 0;

  upsertPushSubscription(subscription, true);

  const testPayload = {
    ...PUSH_REMINDER_PAYLOAD,
    title: "🔔 Evaluator Roleplay BRI",
    body:
      delaySeconds > 0
        ? "Notifikasi latar belakang aktif! Ini contoh pengingat otomatis Minggu pukul 21.00 WIB sebelum panduan terhapus."
        : "Notifikasi HP aktif! Pengingat otomatis akan masuk setiap Minggu pukul 21.00 WIB walau aplikasi ditutup.",
    tag: `bri-roleplay-test-${Date.now()}`,
  };

  if (delaySeconds > 0) {
    const timer = setTimeout(() => {
      void sendPushNotificationToSubscription(subscription, testPayload);
    }, delaySeconds * 1000);
    timer.unref();
    res.json({ ok: true, scheduled: true, delaySeconds });
    return;
  }

  const result = await sendPushNotificationToSubscription(subscription, testPayload);
  if (!result.ok) {
    const code = result.statusCode === 404 || result.statusCode === 410 ? 410 : 502;
    res.status(code).json({
      ok: false,
      error: result.error || "Gagal mengirim notifikasi push ke perangkat.",
    });
    return;
  }

  res.json({ ok: true, delivered: true });
});

app.post("/api/push/median-test", async (req: Request, res: Response) => {
  if (!hasOneSignalServerConfig()) {
    res.status(400).json({
      ok: false,
      error: "ONESIGNAL_APP_ID / ONESIGNAL_REST_API_KEY belum terpasang di server.",
    });
    return;
  }

  const rawId = typeof req.body?.subscriptionId === "string" ? req.body.subscriptionId.trim() : "";
  if (rawId && !/^[a-zA-Z0-9_-]{8,128}$/.test(rawId)) {
    res.status(400).json({ ok: false, error: "ID langganan OneSignal tidak valid." });
    return;
  }

  const rawDelay = Number(req.body?.delaySeconds ?? 0);
  const delaySeconds = Number.isFinite(rawDelay)
    ? Math.max(0, Math.min(15, Math.round(rawDelay)))
    : 0;

  const title = "🔔 Evaluator Roleplay BRI";
  const body =
    delaySeconds > 0
      ? "Notifikasi latar belakang aktif! Ini contoh pengingat otomatis Minggu pukul 21.00 WIB sebelum panduan terhapus."
      : "Notifikasi APK aktif! Pengingat otomatis akan masuk setiap Minggu pukul 21.00 WIB.";

  if (delaySeconds > 0) {
    const timer = setTimeout(() => {
      void sendOneSignalNotification({
        title,
        body,
        subscriptionId: rawId || undefined,
      });
    }, delaySeconds * 1000);
    timer.unref();
    res.json({ ok: true, scheduled: true, delaySeconds });
    return;
  }

  const result = await sendOneSignalNotification({
    title,
    body,
    subscriptionId: rawId || undefined,
  });
  if (!result.ok) {
    res.status(502).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, delivered: true });
});

app.get("/.well-known/assetlinks.json", (_req: Request, res: Response) => {
  const pkg = (process.env.ANDROID_ASSETLINKS_PACKAGE || "").trim();
  const shaRaw = (process.env.ANDROID_ASSETLINKS_SHA256 || "").trim();
  const fingerprints = shaRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(s));

  if (!/^[a-zA-Z0-9_.]+$/.test(pkg) || fingerprints.length === 0) {
    res.type("application/json").json([]);
    return;
  }

  res.type("application/json").json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: pkg,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
});

app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : "Kesalahan internal server.";
  res.status(500).json({ error: message });
});

async function startServer() {
  startWeeklyPushScheduler();

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*all", (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Evaluator Roleplay BRI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
