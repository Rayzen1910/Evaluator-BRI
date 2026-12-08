import { handleAnalyzeStream } from "../../src/lib/evaluateHandlers";

export const config = {
  runtime: "edge",
};

export default function handler(req: Request): Promise<Response> {
  return handleAnalyzeStream(req);
}
