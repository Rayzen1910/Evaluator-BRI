import type { ServerResponse } from "http";
import { PUSH_REMINDER_PAYLOAD, validatePushSubscriptionInput } from "../../src/lib/pushSchedule";
import { sendPushNotificationToSubscription, upsertPushSubscription } from "../../src/lib/pushService";
import { NodeReq, readNodeJsonBody, sendNodeJson } from "../../src/lib/vercelPushHelper";

export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendNodeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  const body = await readNodeJsonBody(req);
  const subscription = validatePushSubscriptionInput(body.subscription);
  if (!subscription) {
    sendNodeJson(res, 400, { error: "Langganan push perangkat tidak valid." });
    return;
  }

  const rawDelay = Number(body.delaySeconds ?? 0);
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
    await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
  }

  const result = await sendPushNotificationToSubscription(subscription, testPayload);
  if (!result.ok) {
    const code = result.statusCode === 404 || result.statusCode === 410 ? 410 : 502;
    sendNodeJson(res, code, {
      ok: false,
      error: result.error || "Gagal mengirim notifikasi push ke perangkat.",
    });
    return;
  }

  sendNodeJson(res, 200, { ok: true, delivered: true });
}
