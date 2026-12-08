import type { ServerResponse } from "http";
import { validatePushSubscriptionInput } from "../../src/lib/pushSchedule";
import { upsertPushSubscription } from "../../src/lib/pushService";
import { NodeReq, readNodeJsonBody, sendNodeJson } from "../../src/lib/vercelPushHelper";

export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendNodeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  const body = await readNodeJsonBody(req);
  const subscription = validatePushSubscriptionInput(body.subscription);
  if (!subscription) {
    sendNodeJson(res, 400, { error: "Data langganan push tidak valid." });
    return;
  }
  const reminderEnabled = body.reminderEnabled !== false;
  const { id } = upsertPushSubscription(subscription, reminderEnabled);
  sendNodeJson(res, 200, { ok: true, id });
}
