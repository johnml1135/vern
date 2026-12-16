// The worker thread entry (bundled to dist/fwmd-check-worker.cjs): runs the standard's `check()` off the extension
// host, so a 5 MB Guide costs the host a message and not seconds of its one thread (#319).
import { parentPort } from "node:worker_threads";
import { check } from "markdown-it-fwmd/check";
import { type CheckReply, type CheckRequest, newFindings } from "./fwmd-standard-findings.ts";

parentPort?.on("message", (m: CheckRequest) => {
  let reply: CheckReply;
  try {
    const all = check(m.text);
    reply = { id: m.id, ok: true, findings: newFindings(all), total: all.length };
  } catch (e) {
    reply = { id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  parentPort?.postMessage(reply);
});
