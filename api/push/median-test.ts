import type { ServerResponse } from "http";
import { hasOneSignalServerConfig, sendOneSignalNotification } from "../../src/lib/pushService";
import { NodeReq, readNodeJsonBody, sendNodeJson } from "../../src/lib/vercelPushHelper";

export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendNodeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  if (!hasOneSignalServerConfig()) {
    sendNodeJson(res, 400, {
      ok: false,
      error: "ONESIGNAL_APP_ID / ONESIGNAL_REST_API_KEY belum terpasang di server.",
    });
    return;
  }

  const body = await readNodeJsonBody(req);
  const rawId = typeof body.subscriptionId === "string" ? body.subscriptionId.trim() : "";
  if (rawId && !/^[a-zA-Z0-9_-]{8,128}$/.test(rawId)) {
    sendNodeJson(res, 400, { ok: false, error: "ID langganan OneSignal tidak valid." });
    return;
  }

  const rawDelay = Number(body.delaySeconds ?? 0);
  const delaySeconds = Number.isFinite(rawDelay)
    ? Math.max(0, Math.min(15, Math.round(rawDelay)))
    : 0;

  if (delaySeconds > 0) {
    await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
  }

  const title = "🔔 Evaluator Roleplay BRI";
  const msgBody =
    delaySeconds > 0
      ? "Notifikasi latar belakang aktif! Ini contoh pengingat otomatis Minggu pukul 21.00 WIB sebelum panduan terhapus."
      : "Notifikasi APK aktif! Pengingat otomatis akan masuk setiap Minggu pukul 21.00 WIB.";

  const result = await sendOneSignalNotification({
    title,
    body: msgBody,
    subscriptionId: rawId || undefined,
  });
  if (!result.ok) {
    sendNodeJson(res, 502, { ok: false, error: result.error });
    return;
  }
  sendNodeJson(res, 200, { ok: true, delivered: true });
}
