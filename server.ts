import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import { GoogleGenAI, MediaResolution, createPartFromUri } from "@google/genai";
import {
  isValidPushEndpointUrl,
  PUSH_REMINDER_PAYLOAD,
  validatePushSubscriptionInput,
} from "./src/lib/pushSchedule";
import {
  getVapidPublicKey,
  hasPushSubscription,
  removePushSubscriptionByEndpoint,
  sendPushNotificationToSubscription,
  startWeeklyPushScheduler,
  upsertPushSubscription,
} from "./src/lib/pushService";

const PORT = 3000;
const app = express();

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
- DILARANG KERAS memasukkan masalah artikulasi, pelafalan, atau suara kurang jelas ke dalam "whatsappLines".`;

const VOCAL_ISOLATION_INSTRUCTION = `

ATURAN TAMBAHAN FOKUS SUARA PESERTA (SARING SUARA ADZAN & KEBISINGAN LATAR):
- Abaikan Suara Latar & Adzan: Fokuskan pendengaran sepenuhnya hanya pada suara percakapan langsung antara petugas BRI (Satpam/Teller/CS/UB) dan nasabah yang ada di dalam layar. Abaikan sepenuhnya suara adzan, pengeras suara masjid, pengumuman ruangan, suara kendaraan, atau obrolan orang di luar kamera.
- Konfirmasi Visual Gerak Bibir (Lip-Sync): Apabila di detik tertentu suara adzan atau kebisingan terdengar cukup keras menutupi audio, perhatikan gerakan bibir, ekspresi wajah, dan gestur tangan peserta di video. Jika gerak bibir dan gestur peserta jelas menunjukkan ia tetap mengucapkan salam, menyebut nama/KTP, atau menjelaskan prosedur sesuai skrip dengan lancar, nyatakan dialog tersebut TERUCAP / SESUAI dan JANGAN PERNAH menandai sebagai kesalahan maupun menyuruh peserta mengulang video hanya karena tertutup suara adzan/latar.`;

const MODEL_CHAIN = [
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" }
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

setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt < cutoff) {
      jobs.delete(id);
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
      const ext = path.extname(file.originalname) || ".mp4";
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
    }
  }),
  limits: {
    fileSize: 500 * 1024 * 1024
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

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY belum terpasang di server. Silakan periksa konfigurasi pada panel Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}

function buildFallbackChain(initialModel: string): Array<{ id: string; label: string }> {
  const idx = MODEL_CHAIN.findIndex((m) => m.id === initialModel);
  if (idx === -1) return [...MODEL_CHAIN];
  return MODEL_CHAIN.slice(idx);
}

function getHttpStatusFromError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record.status === "number") return record.status;
  if (typeof record.code === "number") return record.code;
  const msg = typeof record.message === "string" ? record.message : "";
  const match = msg.match(/\b(400|401|403|404|429|500|503)\b/);
  return match ? Number(match[1]) : undefined;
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
}): Promise<void> {
  const { jobId, tempFilePath, originalFilename, mimeType, initialModel, userPrompt, isolateVoice } = params;

  const updateJob = (patch: Partial<JobRecord>) => {
    const existing = jobs.get(jobId);
    if (existing) {
      jobs.set(jobId, { ...existing, ...patch });
    }
  };

  let uploadedGeminiFileName: string | undefined;
  let ai: GoogleGenAI | undefined;

  try {
    ai = getGeminiClient();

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
      if (++attempts > 80) {
        throw new Error("Waktu tunggu pemrosesan video di Gemini habis.");
      }
      updateJob({
        status: "uploading",
        statusText: "Memproses Video di Gemini...",
        progress: Math.min(85, 45 + attempts * 2)
      });
      await delayWithAbort(3000, jobId);
      currentFile = await ai.files.get({ name: currentFile.name! });
    }

    if (currentFile.state === "FAILED") {
      throw new Error("Pemrosesan video di Gemini gagal.");
    }
    if (!currentFile.uri) {
      throw new Error("URI file video Gemini tidak ditemukan.");
    }

    const systemInstruction = isolateVoice
      ? `${SYSTEM_INSTRUCTION_V6}${VOCAL_ISOLATION_INSTRUCTION}`
      : SYSTEM_INSTRUCTION_V6;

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
        usedModel: model.id,
        didFallback: isFallbackStep
      });

      const invokeModel = () =>
        ai!.models.generateContent({
          model: model.id,
          contents: [
            createPartFromUri(currentFile.uri!, currentFile.mimeType || mimeType),
            userPrompt
          ],
          config: {
            systemInstruction,
            mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
            responseMimeType: "application/json"
          }
        });

      try {
        const response = await invokeModel();
        const rawText = (response.text ?? "").trim();
        if (!rawText) {
          throw new Error("Gemini tidak mengembalikan teks evaluasi.");
        }
        updateJob({
          status: "done",
          statusText: "Selesai",
          progress: 100,
          usedModel: model.id,
          didFallback: isFallbackStep,
          rawText
        });
        return;
      } catch (err) {
        const status = getHttpStatusFromError(err);
        if (status === 400 || status === 401 || status === 403) {
          throw new Error(
            `Akses API ditolak atau konfigurasi tidak valid (Error ${status}). Periksa GEMINI_API_KEY di panel Settings > Secrets.`
          );
        }

        if (status === 429 || status === 503) {
          lastErrorMessage = `Model ${model.label} sedang sibuk / kuota penuh (${status}).`;
          if (i < chain.length - 1) {
            continue;
          }

          for (let sec = 60; sec > 0; sec--) {
            updateJob({
              status: "fallback",
              statusText: `Kuota penuh (${status}), cooldown ${sec} dtk...`,
              progress: 90
            });
            await delayWithAbort(1000, jobId);
          }

          updateJob({
            status: "fallback",
            statusText: `Mencoba ulang ${model.label}...`,
            progress: 95
          });

          const retryRes = await invokeModel();
          const retryText = (retryRes.text ?? "").trim();
          if (!retryText) {
            throw new Error("Gemini tidak mengembalikan teks evaluasi.");
          }
          updateJob({
            status: "done",
            statusText: "Selesai",
            progress: 100,
            usedModel: model.id,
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

app.post("/api/evaluate/start", upload.single("video"), (req: Request, res: Response) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      res.status(500).json({
        error:
          "GEMINI_API_KEY belum terpasang di server. Silakan periksa konfigurasi pada panel Settings > Secrets."
      });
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
      isolateVoice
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
