import { parentPort } from "node:worker_threads";
import { check } from "markdown-it-fwmd/check";
import type { CheckReply, CheckRequest } from "./check-protocol.js";

parentPort?.on("message", (m: CheckRequest) => {
  let reply: CheckReply;
  try {
    const diagnostics = check(m.text);
    reply = { id: m.id, ok: true, diagnostics };
  } catch (err) {
    reply = { id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  parentPort?.postMessage(reply);
});
