import {
  emptyDocument,
  type LexiconDocument,
  lexiconContent,
  type PanGlossEngine,
} from "@vern/engine";
import { describe, expect, it } from "vitest";
import { sendRoots } from "./roots-send.ts";

const doc = (stem: string): LexiconDocument =>
  ({
    ...emptyDocument("g", "f", null),
    entries: [{ id: stem, stem }],
  }) as LexiconDocument;

function engine(held?: LexiconDocument) {
  const sent: LexiconDocument[] = [];
  let content = held && lexiconContent(held);
  const port = {
    sentLexicon: () => content,
    lexicon: async (d: LexiconDocument) => {
      sent.push(d);
      content = lexiconContent(d);
      return { ok: false, error: { code: "bad_request", message: "no" } };
    },
  } as unknown as PanGlossEngine;
  return { sent, engines: [{ project: "p", engine: port }] };
}

describe("sendRoots", () => {
  const notices: (string | undefined)[] = [];
  const heard = (_: string, n: string | undefined) => notices.push(n);

  it("sends the file's roots, and says a refusal", async () => {
    const e = engine();
    await sendRoots(e.engines, () => doc("a"), heard);
    expect(e.sent).toEqual([doc("a")]);
    expect(notices.at(-1)).toContain("no");
  });

  it("takes the roots back when the file is gone", async () => {
    const e = engine(doc("a"));
    await sendRoots(e.engines, () => emptyDocument("g", "", null), heard);
    expect(e.sent.map((d) => d.entries)).toEqual([[]]);
  });

  it("sends nothing a serve was already sent, none where there never were roots, none for an unreadable file", async () => {
    const same = engine(doc("a"));
    await sendRoots(
      same.engines,
      () => ({ ...doc("a"), sourceGrammarFingerprint: "other" }),
      heard,
    );
    const never = engine();
    await sendRoots(never.engines, () => emptyDocument("g", "", null), heard);
    const broken = engine(doc("a"));
    await sendRoots(broken.engines, () => undefined, heard);
    expect([same.sent, never.sent, broken.sent]).toEqual([[], [], []]);
  });
});
