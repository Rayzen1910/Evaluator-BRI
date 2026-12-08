import type { ServerResponse } from "http";
import { isValidPushEndpointUrl } from "../../src/lib/pushSchedule";
import { hasPushSubscription } from "../../src/lib/pushService";
import { NodeReq, readNodeJsonBody, sendNodeJson } from "../../src/lib/vercelPushHelper";

export default async function handler(req: NodeReq, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendNodeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  const body = await readNodeJsonBody(req);
  const endpoint = body.endpoint;
  if (!isValidPushEndpointUrl(endpoint)) {
    sendNodeJson(res, 400, { error: "Endpoint push tidak valid." });
    return;
  }
  sendNodeJson(res, 200, { subscribed: hasPushSubscription(endpoint) });
}
