import type { ServerResponse } from "http";
import { getVapidPublicKey } from "../../src/lib/pushService";
import { NodeReq, sendNodeJson } from "../../src/lib/vercelPushHelper";

export default function handler(req: NodeReq, res: ServerResponse): void {
  if (req.method !== "GET") {
    sendNodeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  try {
    sendNodeJson(res, 200, { publicKey: getVapidPublicKey() });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal menyiapkan kunci Web Push.";
    sendNodeJson(res, 500, { error: message });
  }
}
