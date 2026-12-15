// The worker thread entry (bundled to dist/guide-worker.cjs): reads a large Guide off the extension host (#264).
import { parentPort } from "node:worker_threads";
import { analyseLargeGuide, type LargeReply, type LargeRequest } from "./guide-large.ts";

parentPort?.on("message", (m: LargeRequest) => {
  let reply: LargeReply;
  try {
    reply = { id: m.id, ok: true, analysis: analyseLargeGuide(m.text, m.project) };
  } catch (e) {
    reply = { id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  parentPort?.postMessage(reply);
});
