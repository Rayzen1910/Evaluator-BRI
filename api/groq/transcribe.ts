import type { IncomingMessage, ServerResponse } from "http";

export const config = { api: { bodyParser: false } };

interface NodeReq extends IncomingMessage {
  body?: unknown;
}

export interface NormalizedUtterance {
  startSec: number;
  endSec: number;
  speaker: number;
  text: string;
}

type TranscribeResult = {
  status: number;
  body: { utterances: NormalizedUtterance[]; transcript: string; fullText: string } | { error: string };
};

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120_000;
const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const BRI_GLOSSARY_PROMPT =
  "Percakapan layanan nasabah Bank BRI membahas BRImo, BritAma, QLola, QRIS, IKO, Reksadana, Tabungan Emas, KSEI, nomor 1500017, serta nominal Rupiah.";
const MAX_PROMPT_HINT_CHARS = 200;

/** Satu baris, <= 200 karakter: kata kunci skrip dari klien untuk prompt Whisper. */
function sanitizePromptHint(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PROMPT_HINT_CHARS)
    .trim();
}

const ALLOWED_AUDIO_TYPES = new Map<string, string>([
  ["audio/wav", "audio.wav"],
  ["audio/x-wav", "audio.wav"],
  ["audio/wave", "audio.wav"],
  ["audio/webm", "audio.webm"],
  ["audio/mpeg", "audio.mp3"],
  ["audio/mp4", "audio.mp4"],
  ["audio/ogg", "audio.ogg"],
]);

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}

function sanitizeForLog(message: string, key?: string): string {
  let out = message;
  if (key) out = out.split(key).join("[redacted]");
  out = out
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/((?:authorization|x-groq-key|api[_-]?key)["'=\s:]+)\S+/gi, "$1[redacted]");
  return out.slice(0, 500);
}

function formatTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function resolveApiKey(headerKey: string | undefined): string | undefined {
  return headerKey?.trim() || undefined;
}

function normalizeGroqResponse(data: unknown): {
  utterances: NormalizedUtterance[];
  transcript: string;
  fullText: string;
} {
  const root = (data ?? {}) as {
    text?: unknown;
    segments?: Array<Record<string, unknown>>;
  };
  const utterances: NormalizedUtterance[] = (root.segments ?? [])
    .filter((s) => !(Number(s.no_speech_prob) > 0.6) && !(Number(s.compression_ratio) > 2.4))
    .map((s) => ({
      startSec: Number.isFinite(Number(s.start)) ? Number(s.start) : 0,
      endSec: Number.isFinite(Number(s.end)) ? Number(s.end) : 0,
      speaker: 0,
      text: String(s.text ?? "").trim(),
    }))
    .filter((u) => u.text.length > 0);

  const rawText = String(root.text ?? "").trim();
  const transcript =
    utterances.length > 0
      ? utterances.map((u) => `[${formatTimestamp(u.startSec)}] Speaker 0: ${u.text}`).join("\n")
      : rawText
        ? `[00:00] Speaker 0: ${rawText}`
        : "";

  return {
    utterances,
    transcript,
    fullText: utterances.map((u) => u.text).join(" ") || rawText,
  };
}

async function transcribeWithGroqUpstream(params: {
  audio: Uint8Array;
  contentTypeRaw: string | undefined;
  apiKey: string | undefined;
  promptHint?: string;
  signal?: AbortSignal;
}): Promise<TranscribeResult> {
  const { audio, apiKey } = params;
  const contentType = (params.contentTypeRaw ?? "").split(";")[0].trim().toLowerCase();
  const filename = ALLOWED_AUDIO_TYPES.get(contentType);

  if (!apiKey) {
    return {
      status: 401,
      body: { error: "Header x-groq-key wajib diisi dengan API key Groq milik Anda (BYOK)." },
    };
  }
  if (!filename) {
    return { status: 415, body: { error: "Content-Type harus audio/wav atau audio/webm." } };
  }
  if (audio.byteLength === 0) {
    return { status: 400, body: { error: "Body audio kosong." } };
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    return { status: 413, body: { error: "Ukuran audio melebihi batas maksimum 25 MB." } };
  }

  const form = new FormData();
  form.append("file", new Blob([audio as BlobPart], { type: contentType }), filename);
  form.append("model", "whisper-large-v3");
  form.append("language", "id");
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  const promptHint = sanitizePromptHint(params.promptHint);
  form.append("prompt", promptHint ? `${BRI_GLOSSARY_PROMPT}, ${promptHint}` : BRI_GLOSSARY_PROMPT);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (params.signal?.aborted) controller.abort();
  params.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const upstream = await fetch(GROQ_TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });

    if (!upstream.ok) {
      let detail = "";
      try {
        detail =
          typeof upstream.text === "function"
            ? await upstream.text()
            : JSON.stringify(await upstream.json());
      } catch {
        detail = "";
      }
      const message = sanitizeForLog(detail || `Groq HTTP ${upstream.status}`, apiKey);
      console.error(`[groq/transcribe] upstream ${upstream.status}: ${message}`);
      return { status: upstream.status, body: { error: message } };
    }

    const data: unknown = await upstream.json().catch(() => null);
    return { status: 200, body: normalizeGroqResponse(data) };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err || "Groq request failed");
    const message = sanitizeForLog(raw, apiKey);
    console.error(`[groq/transcribe] request failed: ${message}`);
    return { status: 502, body: { error: message } };
  } finally {
    clearTimeout(timeout);
    params.signal?.removeEventListener("abort", onAbort);
  }
}

function getNodeHeader(req: NodeReq, name: string): string | undefined {
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === name) {
      const raw = Array.isArray(value) ? value[0] : value;
      return raw?.trim() || undefined;
    }
  }
  return undefined;
}

function getQueryParam(req: NodeReq, name: string): string | undefined {
  const queryIndex = (req.url || "").indexOf("?");
  if (queryIndex < 0) return undefined;
  return new URLSearchParams((req.url || "").slice(queryIndex + 1)).get(name)?.trim() || undefined;
}

async function readNodeAudioBody(req: NodeReq): Promise<Uint8Array> {
  const body = req.body as unknown;
  if (Buffer.isBuffer(body)) return new Uint8Array(body);
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string" && body.length > 0) return new TextEncoder().encode(body);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_AUDIO_BYTES) {
      throw new Error("Ukuran audio melebihi batas maksimum 25 MB.");
    }
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Vercel serverless (Node) handler for POST /api/groq/transcribe. */
export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  try {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed. Gunakan POST." });
      return;
    }

    const audio = await readNodeAudioBody(req);
    const result = await transcribeWithGroqUpstream({
      audio,
      contentTypeRaw: getNodeHeader(req, "content-type"),
      apiKey: resolveApiKey(getNodeHeader(req, "x-groq-key")),
      promptHint: getNodeHeader(req, "x-groq-prompt") ?? getQueryParam(req, "prompt"),
    });
    sendJson(res, result.status, result.body);
  } catch (err) {
    const message = sanitizeForLog(err instanceof Error ? err.message : String(err || "Internal server error"));
    console.error(`[groq/transcribe] handler failed: ${message}`);
    if (!res.headersSent) {
      sendJson(res, 500, { error: message || "Internal server error." });
    } else if (typeof res.end === "function") {
      res.end();
    }
  }
}
