import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonical, parseTranscript } from "../src/fake-pangloss.ts";

const pin = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../pangloss.pin.json", import.meta.url)), "utf8"),
) as { tag: string };

describe("transcript fixtures", () => {
  it("canonical ignores id and key order", () => {
    expect(canonical({ id: "9", op: "parse", word: "a" })).toBe(
      canonical({ word: "a", op: "parse" }),
    );
  });

  it("basic fixture parses and carries the current pin", () => {
    const t = parseTranscript(
      readFileSync(
        fileURLToPath(new URL("./fixtures/basic.transcript.jsonl", import.meta.url)),
        "utf8",
      ),
    );
    expect(t.entries.length).toBeGreaterThan(0);
    expect(t.header.pin).toBe(pin.tag);
  });

  it("rejects a transcript without a header", () => {
    expect(() => parseTranscript('{"type":"ready"}\n')).toThrow();
  });
});
