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
    sentLexicon: () => (content === undefined ? undefined : { content }),
    lexicon: async (d: LexiconDocument) => {
      sent.push(d);
      content = lexiconContent(d);
      return { ok: false, error: { code: "bad_request", message: "no" } };
    },
  } as unknown as PanGlossEngine;
  /** PanGloss keeps what it held before a refused send. */
  const hold = (d: LexiconDocument) => {
    content = lexiconContent(d);
  };
  return { sent, hold, engines: [{ project: "p", engine: port }] };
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

  it("takes its refusal back when the file is again what PanGloss holds (#689 review)", async () => {
    const e = engine(doc("a"));
    let file = doc("refused");
    const said: (string | undefined)[] = [];
    const hear = (_: string, n: string | undefined) => said.push(n);
    await sendRoots(e.engines, () => file, hear);
    expect(said.at(-1)).toContain("no");
    e.hold(doc("a"));
    file = doc("a");
    await sendRoots(e.engines, () => file, hear);
    expect(said.at(-1)).toBeUndefined();
  });

  it.each([
    ["arrive and go", undefined, ["b", "none"]],
    ["go and come back", "a", ["none", "a"]],
  ])("leaves the file in force when roots %s while a grammar loads", async (_, at, steps) => {
    const e = loading(at === undefined ? undefined : doc(at));
    const of = (s: string) => (s === "none" ? emptyDocument("g", "", null) : doc(s));
    let file = of(at ?? "none");
    const calls = steps.map((s) => {
      file = of(s);
      return sendRoots(e.engines, () => file, heard);
    });
    e.ready();
    await Promise.all(calls);
    expect(e.holds()).toBe(lexiconContent(file));
  });

  it("forwards structured line/column from a lexicon refusal (#587)", async () => {
    const port = {
      sentLexicon: () => undefined,
      lexicon: async () => ({
        ok: false as const,
        error: { code: "bad_request", message: "bad root", line: 6, column: 3 },
      }),
    } as unknown as PanGlossEngine;
    const seen: { notice: string | undefined; location?: { line: number; column?: number } }[] = [];
    await sendRoots(
      [{ project: "p", engine: port }],
      () => doc("a"),
      (_p, notice, location) => {
        seen.push({ notice, ...(location ? { location } : {}) });
      },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.location).toEqual({ line: 6, column: 3 });
  });
});

/** A serve still loading: it takes what it is sent, in order, once ready. */
function loading(held?: LexiconDocument) {
  let content = held && lexiconContent(held);
  let ready = () => {};
  const up = new Promise<void>((done) => {
    ready = done;
  });
  const port = {
    sentLexicon: () => (content === undefined ? undefined : { content }),
    lexicon: async (d: LexiconDocument) => {
      await up;
      content = lexiconContent(d);
      return {
        ok: true,
        value: { inactiveEntries: [], inactive: [] },
      };
    },
  } as unknown as PanGlossEngine;
  return { ready: () => ready(), holds: () => content, engines: [{ project: "p", engine: port }] };
}
