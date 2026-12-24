import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { fakeSegment } from "./fake-segment.ts";
import type { SegmentRequest } from "./types.ts";

// A stdio server that speaks the pangloss.serve JSONL protocol and answers from a recorded
// transcript. Run it as `node fake-pangloss.ts <transcript.jsonl>`.
//
// Transcript format, one JSON object per line:
//   {"type":"transcript","pin":"v0.51.0","schema":"pangloss.serve","schemaVersion":4}
//   {"type":"ready", ...}                      emitted at startup (or a {"type":"fatal"} line, then exit 1)
//   {"request":{"op":"parse","word":"x"},"response":{"type":"result", ...}}   id is added on replay
//   {"request":{...},"response":{"type":"crash","exitCode":3}}   exit without replying
//   {"request":{...},"response":{"type":"hold"}}   no reply until a `cancel` names the request, then the
//     cancelled reply serve gives (`stopReason: "cancelled"`; status CANCELLED for parse, no words for segment)
//   {"request":{...},"partials":[{...}],"response":{...}}   each `partials` item is sent first as a
//     `{"id","type":"partial",...}` frame (a first answer, PanGloss #1326), then the response for the same id
// A `segment` request with no recorded entry is answered by `fakeSegment` (texts a test cannot know in advance).

export interface TranscriptEntry {
  request: Record<string, unknown>;
  /** Frames sent before the response, each as `type: "partial"` with the request's id. */
  partials?: Record<string, unknown>[];
  response: Record<string, unknown>;
}

export interface Transcript {
  header: Record<string, unknown>;
  startup: Record<string, unknown>;
  entries: TranscriptEntry[];
}

export function parseTranscript(text: string): Transcript {
  const lines = text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const header = lines.shift();
  const startup = lines.shift();
  if (header?.type !== "transcript") throw new Error("transcript must start with a header line");
  if (startup?.type !== "ready" && startup?.type !== "fatal") {
    throw new Error("transcript line 2 must be ready or fatal");
  }
  const entries = lines.map((l) => {
    if (typeof l.request !== "object" || typeof l.response !== "object") {
      throw new Error("transcript entry needs request and response");
    }
    return l as unknown as TranscriptEntry;
  });
  return { header, startup, entries };
}

/** Stable key: keys sorted, `id` dropped. */
export function canonical(request: Record<string, unknown>): string {
  const { id: _id, ...rest } = request;
  return JSON.stringify(
    Object.fromEntries(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1))),
  );
}

export function runFakePangloss(
  transcript: Transcript,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  exit: (code: number) => void,
): void {
  const send = (obj: unknown) => output.write(`${JSON.stringify(obj)}\n`);
  send(transcript.startup);
  if (transcript.startup.type === "fatal") {
    exit(1);
    return;
  }
  const remaining = [...transcript.entries];
  // Requests held for a cancel, by id (op and mode kept to shape the cancelled reply).
  const held = new Map<string, Record<string, unknown>>();
  const pendingCancels = new Set<string>();
  const answered = new Set<string>();
  const cancelledBody = (req: Record<string, unknown>): Record<string, unknown> => {
    if (req.op === "segment") {
      return {
        mode: req.mode,
        ...(req.mode === "words" ? { words: [] } : { lang: req.lang ?? "en", results: [] }),
      };
    }
    // serve builds the screen when the grammar opens (PanGloss #1179), so a cancelled screen finds it `built`: no rows, nothing kept.
    if (req.op === "screen") {
      return {
        build: { status: "built", templateStage: "none (fewer than 800 words)" },
        counts: { yes: 0, no: 0, undecided: 0 },
        rows: [],
      };
    }
    return { status: "CANCELLED", exitCode: 0, result: "", workSteps: 0, guessed: false };
  };
  const cancelled = (id: string, req: Record<string, unknown>) =>
    send({ id, type: "result", op: req.op, stopReason: "cancelled", ...cancelledBody(req) });
  createInterface({ input })
    .on("line", (line) => {
      if (line.trim() === "") return;
      let req: Record<string, unknown>;
      if (Buffer.byteLength(line) > 1_048_576) {
        send({ id: null, type: "error", code: "request_too_large", message: "line too large" });
        return;
      }
      try {
        req = JSON.parse(line) as Record<string, unknown>;
      } catch {
        send({ id: null, type: "error", code: "bad_request", message: "invalid JSON" });
        return;
      }
      const id = req.id;
      if (typeof id !== "string") {
        send({ id: null, type: "error", code: "bad_request", message: "id must be a string" });
        return;
      }
      if (req.op === "shutdown") {
        send({ id, type: "bye" });
        exit(0);
        return;
      }
      if (req.op === "cancel") {
        const extra = Object.keys(req).filter((k) => !["id", "op", "target"].includes(k));
        if (typeof req.target !== "string" || extra.length > 0) {
          send({ id, type: "error", code: "bad_request", message: "cancel takes only target" });
          return;
        }
        const target = String(req.target);
        const hold = held.get(target);
        send({
          id,
          type: "result",
          op: "cancel",
          target,
          state: hold ? "running" : answered.has(target) ? "finished" : "pending",
        });
        if (hold) {
          held.delete(target);
          cancelled(target, hold);
        } else pendingCancels.add(target);
        return;
      }
      if (pendingCancels.delete(id)) {
        cancelled(id, req);
        return;
      }
      const key = canonical(req);
      const at = remaining.findIndex((e) => canonical(e.request) === key);
      if (at < 0 && req.op === "segment") {
        const r = fakeSegment(req as unknown as SegmentRequest);
        if (r.ok) send({ id, type: "result", op: "segment", mode: req.mode, ...r.value });
        else send({ id, type: "error", code: r.error.code, message: r.error.message });
        answered.add(id);
        return;
      }
      if (at < 0) {
        send({
          id,
          type: "error",
          code: "no_transcript_match",
          message: `no recorded response for ${key}`,
        });
        return;
      }
      const [entry] = remaining.splice(at, 1);
      if (entry?.response.type === "crash") {
        exit(Number(entry.response.exitCode ?? 1));
        return;
      }
      for (const p of entry?.partials ?? []) send({ id, type: "partial", ...p });
      if (entry?.response.type === "hold") {
        held.set(id, req);
        return;
      }
      answered.add(id);
      send({ id, ...entry?.response });
    })
    .on("close", () => exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Mimics `pangloss serve --project <transcript>`; a bare path works too.
  const at = process.argv.indexOf("--project");
  const path = at > 0 ? process.argv[at + 1] : process.argv[2];
  if (!path) {
    process.stderr.write("usage: fake-pangloss.ts [serve --project] <transcript.jsonl>\n");
    process.exit(2);
  }
  runFakePangloss(parseTranscript(readFileSync(path, "utf8")), process.stdin, process.stdout, (c) =>
    process.exit(c),
  );
}
