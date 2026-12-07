import type { WordAnalysis } from "@vern/engine";

export type StatusTone = "ok" | "guessed" | "none" | "warn";

export interface StatusView {
  label: string;
  tone: StatusTone;
}

/** The status chip for a word (analysis.md, Views): parsed (n), unparsed, guessed, and so on. */
export function statusView(a: WordAnalysis): StatusView {
  switch (a.status) {
    case "invalid-shape":
      return { label: "not in alphabet", tone: "none" };
    case "cap":
      return { label: "stopped (cap)", tone: "warn" };
    case "timeout":
      return { label: "timed out", tone: "warn" };
    case "memcap":
      return { label: "stopped (memory)", tone: "warn" };
    case "no-parse":
      return { label: "unparsed", tone: "none" };
    case "ok": {
      const n = a.analyses.length;
      if (a.guessed) return { label: n > 0 ? `guessed (${n})` : "guessed", tone: "guessed" };
      return { label: n > 0 ? `parsed (${n})` : "parsed", tone: "ok" };
    }
  }
}
