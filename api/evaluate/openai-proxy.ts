export const config = {
  runtime: "edge",
};

interface OpenAIProxyRequest {
  baseUrl?: unknown;
  apiKey?: unknown;
  payload?: unknown;
}

function isBlockedHostname(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

function validateBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("https://")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (isBlockedHostname(parsed.hostname)) return null;
    return trimmed.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  let body: OpenAIProxyRequest;
  try {
    body = (await req.json()) as OpenAIProxyRequest;
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (
    typeof body.baseUrl !== "string" ||
    typeof body.apiKey !== "string" ||
    !body.apiKey.trim() ||
    typeof body.payload !== "object" ||
    body.payload === null
  ) {
    return Response.json(
      { error: "Missing or invalid baseUrl, apiKey, or payload" },
      { status: 400 }
    );
  }

  const normalizedBaseUrl = validateBaseUrl(body.baseUrl);
  if (!normalizedBaseUrl) {
    return Response.json(
      { error: "Invalid or blocked baseUrl: must be public https:// URL" },
      { status: 400 }
    );
  }

  const targetUrl = `${normalizedBaseUrl}/chat/completions`;
  const apiKey = body.apiKey.trim();

  try {
    const upstream = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body.payload),
    });

    const responseText = await upstream.text();
    const contentType = upstream.headers.get("content-type") || "application/json";
    return new Response(responseText, {
      status: upstream.status,
      headers: { "Content-Type": contentType },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Upstream request failed";
    return Response.json({ error: `Proxy upstream error: ${msg}` }, { status: 502 });
  }
}
