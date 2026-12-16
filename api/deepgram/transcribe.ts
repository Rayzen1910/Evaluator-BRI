import type { IncomingMessage, ServerResponse } from "http";

export const config = { api: { bodyParser: false } };

interface NodeReq extends IncomingMessage {
  body?: unknown;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}

export interface NormalizedUtterance {
  startSec: number;
  endSec: number;
  speaker: number;
  text: string;
}

type TranscribeResult = {
  status: number;
  body: { utterances: NormalizedUtterance[]; fullText: string } | { error: string };
};

const MAX_KEYTERMS = 100;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120_000;
const ALLOWED_AUDIO_TYPES = new Set(["audio/wav", "audio/x-wav", "audio/wave", "audio/webm"]);

function sanitizeForLog(message: string, key?: string): string {
  let out = message;
  if (key) out = out.split(key).join("[redacted]");
  out = out
    .replace(/Token\s+\S+/gi, "Token [redacted]")
    .replace(/((?:authorization|x-deepgram-key|api[_-]?key)["'=\s:]+)\S+/gi, "$1[redacted]");
  return out.slice(0, 500);
}

function parseKeyterms(values: Iterable<string>): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const value of values) {
    for (const part of value.split(",")) {
      const term = part.trim();
      if (!term || seen.has(term)) continue;
      seen.add(term);
      terms.push(term);
      if (terms.length >= MAX_KEYTERMS) return terms;
    }
  }
  return terms;
}

function keytermsFromSearchParams(params: URLSearchParams): string[] {
  // Accept repeated/comma-separated `keyterm` and `keyterms` query params.
  return parseKeyterms([...params.getAll("keyterm"), ...params.getAll("keyterms")]);
}

function resolveApiKey(headerKey: string | undefined): string | undefined {
  return headerKey?.trim() || undefined;
}

const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
const DEEPGRAM_BASE_PARAMS = "model=nova-3&diarize=true&smart_format=true&utterances=true";

/**
 * URL /v1/listen untuk code-switching Indonesia-Inggris (banking):
 * utama `language=multi` + `language_hint=id/en`; fallback `language=id` tanpa hint bila akun
 * menolak mode multi (HTTP 400).
 */
function buildDeepgramListenUrl(primary: boolean, keyterms: string[]): URL {
  const url = new URL(`${DEEPGRAM_LISTEN_URL}?${DEEPGRAM_BASE_PARAMS}`);
  if (primary) {
    url.searchParams.set("language", "multi");
    url.searchParams.append("language_hint", "id");
    url.searchParams.append("language_hint", "en");
  } else {
    url.searchParams.set("language", "id");
  }
  for (const term of keyterms) url.searchParams.append("keyterm", term);
  return url;
}

function normalizeDeepgramResponse(data: unknown): { utterances: NormalizedUtterance[]; fullText: string } {
  const root = (data ?? {}) as {
    results?: {
      utterances?: Array<Record<string, unknown>>;
      channels?: Array<{ alternatives?: Array<{ transcript?: unknown }> }>;
    };
  };
  const utterances: NormalizedUtterance[] = (root.results?.utterances ?? [])
    .map((u) => ({
      startSec: Number.isFinite(Number(u.start)) ? Number(u.start) : 0,
      endSec: Number.isFinite(Number(u.end)) ? Number(u.end) : 0,
      speaker: Math.trunc(Number(u.speaker) || 0),
      text: String(u.transcript ?? "").trim(),
    }))
    .filter((u) => u.text.length > 0);
  const channelText = String(root.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "").trim();
  return { utterances, fullText: utterances.map((u) => u.text).join(" ") || channelText };
}

async function transcribeRawAudio(params: {
  audio: Uint8Array;
  contentTypeRaw: string | undefined;
  apiKey: string | undefined;
  keyterms: string[];
  signal?: AbortSignal;
}): Promise<TranscribeResult> {
  const { audio, apiKey, keyterms } = params;
  const contentType = (params.contentTypeRaw ?? "").split(";")[0].trim().toLowerCase();

  if (!apiKey) {
    return {
      status: 401,
      body: { error: "Header x-deepgram-key wajib diisi dengan API key Deepgram milik Anda (BYOK)." },
    };
  }
  if (!ALLOWED_AUDIO_TYPES.has(contentType)) {
    return { status: 415, body: { error: "Content-Type harus audio/wav atau audio/webm." } };
  }
  if (audio.byteLength === 0) {
    return { status: 400, body: { error: "Body audio kosong." } };
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    return { status: 413, body: { error: "Ukuran audio melebihi batas maksimum 10 MB." } };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (params.signal?.aborted) controller.abort();
  params.signal?.addEventListener("abort", onAbort, { once: true });

  const postAudio = (target: URL): Promise<Response> =>
    fetch(target, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": contentType,
      },
      body: audio as BodyInit,
      signal: controller.signal,
    });

  try {
    let upstream = await postAudio(buildDeepgramListenUrl(true, keyterms));
    if (upstream.status === 400) {
      // Sebagian akun menolak `language=multi`/`language_hint`: ulangi sekali dengan bahasa Indonesia saja.
      console.warn(
        "[deepgram/transcribe] upstream 400 pada mode multi; retry sekali dengan language=id."
      );
      try {
        await upstream.text();
      } catch {
        // abaikan body percobaan pertama
      }
      upstream = await postAudio(buildDeepgramListenUrl(false, keyterms));
    }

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
      const message = sanitizeForLog(detail || `Deepgram HTTP ${upstream.status}`, apiKey);
      console.error(`[deepgram/transcribe] upstream ${upstream.status}: ${message}`);
      return { status: upstream.status, body: { error: message } };
    }

    const data: unknown = await upstream.json().catch(() => null);
    return { status: 200, body: normalizeDeepgramResponse(data) };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err || "Deepgram request failed");
    const message = sanitizeForLog(raw, apiKey);
    console.error(`[deepgram/transcribe] request failed: ${message}`);
    return { status: 502, body: { error: message } };
  } finally {
    clearTimeout(timeout);
    params.signal?.removeEventListener("abort", onAbort);
  }
}

function jsonResponse(status: number, body: TranscribeResult["body"]): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** Web-standard handler reused by the local Express server via mountWebHandler in server.ts. */
export async function handleDeepgramTranscribe(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed. Gunakan POST." });
  }
  const url = new URL(req.url);
  const keyterms = parseKeyterms([
    ...keytermsFromSearchParams(url.searchParams),
    req.headers.get("x-keyterms") ?? "",
    req.headers.get("x-deepgram-keyterms") ?? "",
    req.headers.get("keyterms") ?? "",
  ]);
  const audio = new Uint8Array(await req.arrayBuffer());
  const result = await transcribeRawAudio({
    audio,
    contentTypeRaw: req.headers.get("content-type") ?? undefined,
    apiKey: resolveApiKey(req.headers.get("x-deepgram-key") ?? undefined),
    keyterms,
    signal: req.signal,
  });
  return jsonResponse(result.status, result.body);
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
      throw new Error("Ukuran audio melebihi batas maksimum 10 MB.");
    }
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Vercel serverless (Node) handler for POST /api/deepgram/transcribe. */
export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  try {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed. Gunakan POST." });
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url || "/api/deepgram/transcribe", "http://localhost");
    } catch {
      url = new URL("/api/deepgram/transcribe", "http://localhost");
    }

    const audio = await readNodeAudioBody(req);
    const keyterms = parseKeyterms([
      ...keytermsFromSearchParams(url.searchParams),
      getNodeHeader(req, "x-keyterms") ?? "",
      getNodeHeader(req, "x-deepgram-keyterms") ?? "",
      getNodeHeader(req, "keyterms") ?? "",
    ]);
    const result = await transcribeRawAudio({
      audio,
      contentTypeRaw: getNodeHeader(req, "content-type"),
      apiKey: resolveApiKey(getNodeHeader(req, "x-deepgram-key")),
      keyterms,
    });
    sendJson(res, result.status, result.body);
  } catch (err) {
    const message = sanitizeForLog(err instanceof Error ? err.message : String(err || "Internal server error"));
    console.error(`[deepgram/transcribe] handler failed: ${message}`);
    if (!res.headersSent) {
      sendJson(res, 500, { error: message || "Internal server error." });
    } else if (typeof res.end === "function") {
      res.end();
    }
  }
}
