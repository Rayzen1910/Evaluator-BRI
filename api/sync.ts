import type { IncomingMessage, ServerResponse } from "http";

interface SyncReq extends IncomingMessage {
  body?: unknown;
  method?: string;
}

const ID_PATTERN = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 512 * 1024;
const KEY_PREFIX = "bri_sync:";
const CLAIM_KEY_PREFIX = "bri_sync_claim:";
const CLAIM_TTL_SECONDS = 300; // 5 menit
const TTL_SECONDS = 7776000; // 90 hari
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}

function getRedisConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url || !token) return null;
  return { url, token };
}

async function readJsonBody(req: SyncReq): Promise<Record<string, unknown> | null> {
  if (req.body !== undefined) {
    if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
      return req.body as Record<string, unknown>;
    }
    if (typeof req.body === "string") {
      if (Buffer.byteLength(req.body, "utf8") > MAX_BODY_BYTES) return null;
      try {
        const parsed = JSON.parse(req.body);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) return null;
    chunks.push(buf);
  }
  if (chunks.length === 0) return null;
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isNonEmptyBase64(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  return BASE64_PATTERN.test(value);
}

export default async function handler(req: SyncReq, res: ServerResponse): Promise<void> {
  const method = (req.method || "GET").toUpperCase();
  const url = new URL(req.url || "/", "http://localhost");

  if (method === "GET") {
    const id = url.searchParams.get("id") || "";
    if (!ID_PATTERN.test(id)) {
      sendJson(res, 400, { error: "ID sinkronisasi tidak valid." });
      return;
    }
    const config = getRedisConfig();
    if (!config) {
      sendJson(res, 503, { error: "Sinkronisasi cloud belum dikonfigurasi." });
      return;
    }
    const claimKey = `${CLAIM_KEY_PREFIX}${id}`;
    if (url.searchParams.get("checkClaim") === "1") {
      try {
        const claimResponse = await fetch(`${config.url}/get/${encodeURIComponent(claimKey)}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${config.token}` },
        });
        if (!claimResponse.ok) {
          sendJson(res, 502, { error: "Gagal membaca status klaim sinkronisasi." });
          return;
        }
        const claimData = (await claimResponse.json().catch(() => null)) as { result?: unknown } | null;
        const claimedAtRaw = Number(claimData?.result);
        sendJson(res, 200, {
          claimedAt: Number.isFinite(claimedAtRaw) && claimedAtRaw > 0 ? claimedAtRaw : null,
        });
      } catch {
        sendJson(res, 502, { error: "Gagal membaca status klaim sinkronisasi." });
      }
      return;
    }
    if (url.searchParams.get("claim") === "1") {
      // Best-effort: kegagalan mencatat klaim tidak boleh menggagalkan respons sinkron normal.
      try {
        await fetch(`${config.url}/set/${encodeURIComponent(claimKey)}?EX=${CLAIM_TTL_SECONDS}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.token}`,
            "Content-Type": "text/plain; charset=utf-8",
          },
          body: String(Date.now()),
        });
      } catch {
        // Abaikan: klaim bersifat best-effort.
      }
    }
    try {
      const redisKey = `${KEY_PREFIX}${id}`;
      const response = await fetch(`${config.url}/get/${encodeURIComponent(redisKey)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${config.token}` },
      });
      if (!response.ok) {
        sendJson(res, 502, { error: "Gagal membaca sinkronisasi cloud." });
        return;
      }
      const data = (await response.json().catch(() => null)) as { result?: unknown } | null;
      const raw = data?.result;
      if (raw === null || raw === undefined) {
        sendJson(res, 200, { exists: false });
        return;
      }
      let stored: unknown = raw;
      if (typeof raw === "string") {
        try {
          stored = JSON.parse(raw);
        } catch {
          sendJson(res, 200, { exists: false });
          return;
        }
      }
      if (!stored || typeof stored !== "object") {
        sendJson(res, 200, { exists: false });
        return;
      }
      const record = stored as Record<string, unknown>;
      if (
        !isNonEmptyBase64(record.iv) ||
        !isNonEmptyBase64(record.ciphertext) ||
        typeof record.updatedAt !== "number" ||
        !Number.isFinite(record.updatedAt)
      ) {
        sendJson(res, 200, { exists: false });
        return;
      }
      sendJson(res, 200, {
        exists: true,
        iv: record.iv,
        ciphertext: record.ciphertext,
        updatedAt: record.updatedAt,
      });
    } catch {
      sendJson(res, 502, { error: "Gagal membaca sinkronisasi cloud." });
    }
    return;
  }

  if (method === "POST") {
    const body = await readJsonBody(req);
    if (!body) {
      sendJson(res, 400, { error: "Body sinkronisasi tidak valid." });
      return;
    }
    const id = typeof body.id === "string" ? body.id : "";
    const iv = body.iv;
    const ciphertext = body.ciphertext;
    const updatedAt = body.updatedAt;
    if (
      !ID_PATTERN.test(id) ||
      !isNonEmptyBase64(iv) ||
      !isNonEmptyBase64(ciphertext) ||
      typeof updatedAt !== "number" ||
      !Number.isFinite(updatedAt)
    ) {
      sendJson(res, 400, { error: "Data sinkronisasi tidak valid." });
      return;
    }
    const config = getRedisConfig();
    if (!config) {
      sendJson(res, 503, { error: "Sinkronisasi cloud belum dikonfigurasi." });
      return;
    }
    try {
      const redisKey = `${KEY_PREFIX}${id}`;
      const payload = JSON.stringify({ iv, ciphertext, updatedAt });
      const response = await fetch(
        `${config.url}/set/${encodeURIComponent(redisKey)}?EX=${TTL_SECONDS}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.token}`,
            "Content-Type": "text/plain; charset=utf-8",
          },
          body: payload,
        }
      );
      if (!response.ok) {
        sendJson(res, 502, { error: "Gagal menyimpan sinkronisasi cloud." });
        return;
      }
      const data = (await response.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
      if (data?.error || data?.result === null) {
        sendJson(res, 502, { error: "Gagal menyimpan sinkronisasi cloud." });
        return;
      }
      sendJson(res, 200, { ok: true, updatedAt });
    } catch {
      sendJson(res, 502, { error: "Gagal menyimpan sinkronisasi cloud." });
    }
    return;
  }

  sendJson(res, 405, { error: "Method not allowed" });
}
