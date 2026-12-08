import type { ServerResponse } from "http";
import { NodeReq, sendNodeJson } from "../src/lib/vercelPushHelper";

export default function handler(_req: NodeReq, res: ServerResponse): void {
  const pkg = (process.env.ANDROID_ASSETLINKS_PACKAGE || "").trim();
  const shaRaw = (process.env.ANDROID_ASSETLINKS_SHA256 || "").trim();
  const fingerprints = shaRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(s));

  if (!/^[a-zA-Z0-9_.]+$/.test(pkg) || fingerprints.length === 0) {
    sendNodeJson(res, 200, []);
    return;
  }

  sendNodeJson(res, 200, [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: pkg,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
}
