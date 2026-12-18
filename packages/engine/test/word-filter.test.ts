import { describe, expect, it } from "vitest";
import {
  type CheckVerdict,
  classifyOwnWords,
  classifyWord,
  compileWordPattern,
  filterUnknownWords,
  outsideScript,
  passesPrescreen,
  prescreen,
  scriptClass,
  scriptsOfTags,
  unicodeScriptNames,
  type WordFacts,
} from "../src/index.ts";

const facts = (word: string, over: Partial<WordFacts> = {}): WordFacts => ({
  word,
  count: 1,
  routing: "own",
  status: "misspelled",
  acceptedElsewhere: false,
  ignored: false,
  ...over,
});

describe("classifyWord", () => {
  it("reads the verdict under the span's own grammar", () => {
    expect(classifyWord(facts("a", { status: "accepted" }))).toBe("accepted");
    expect(classifyWord(facts("a"))).toBe("unknown");
    for (const status of ["incomplete", "skipped", "mixed", "unknown-language"] as const)
      expect(classifyWord(facts("a", { status }))).toBe("undecided");
  });

  it("reads a grammar's `ignored` as ignored and its `other-script` as another language", () => {
    expect(classifyWord(facts("a", { status: "ignored" }))).toBe("ignored");
    expect(classifyWord(facts("a", { status: "other-script" }))).toBe("other-language");
  });

  it("puts a span that routes elsewhere or nowhere in another language, whatever a grammar says", () => {
    expect(classifyWord(facts("a", { routing: "elsewhere", status: undefined }))).toBe(
      "other-language",
    );
    expect(classifyWord(facts("a", { routing: "unrouted", status: undefined }))).toBe(
      "other-language",
    );
  });

  it("puts a rejected word that another language accepts in another language", () => {
    expect(classifyWord(facts("a", { acceptedElsewhere: true }))).toBe("other-language");
  });

  // Only the grammar's `other-script` says a word is in another script; a look-alike (`wrong-script`) is not that.
  it("leaves a wrong-script look-alike and an incomplete word undecided, whatever their letters", () => {
    for (const status of ["incomplete", "wrong-script", "unknown-language", "mixed"] as const)
      expect(classifyWord(facts("привет", { status }))).toBe("undecided");
  });

  it("keeps a word this grammar accepts accepted even when another language does too", () => {
    expect(classifyWord(facts("a", { status: "accepted", acceptedElsewhere: true }))).toBe(
      "accepted",
    );
  });

  it("lets the ignore list win", () => {
    expect(classifyWord(facts("a", { ignored: true, status: "accepted" }))).toBe("ignored");
  });
});

describe("filterUnknownWords", () => {
  const words = [
    facts("kitabu"),
    facts("livre", { acceptedElsewhere: true }),
    facts("привет", { status: "other-script" }),
    facts("nyumba", { status: "accepted" }),
    facts("kalamu", { ignored: true }),
    facts("kikombe", { routing: "unrouted", status: undefined }),
    facts("mtoto"),
  ];

  it("keeps unknown words that are not another language, ignored or accepted", () => {
    const r = filterUnknownWords(words);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.value.words.map((w) => w.word)).toEqual(["kitabu", "mtoto"]);
  });

  // Red without the other-language rule: livre, привет and kikombe would be unknown.
  it("drops another language's words before the pattern is applied", () => {
    const r = filterUnknownWords(words, { pattern: "^(livre|привет|kikombe|kitabu)$" });
    if (!r.ok) throw new Error("unexpected");
    expect(r.value.words.map((w) => w.word)).toEqual(["kitabu"]);
    expect(r.value.candidates).toBe(2);
  });

  it("matches the pattern over the NFC word with the u flag, optionally ignoring case", () => {
    const decomposed = "café"; // e + combining acute
    const r = filterUnknownWords([facts(decomposed)], { pattern: "^caf\\u{e9}$" });
    expect(r).toMatchObject({ ok: true, value: { words: [{ word: decomposed }] } });
    const upper = [facts("KITABU")];
    expect(filterUnknownWords(upper, { pattern: "^kitabu$" })).toMatchObject({
      value: { words: [] },
    });
    expect(filterUnknownWords(upper, { pattern: "^kitabu$", caseInsensitive: true })).toMatchObject(
      { value: { words: [{ word: "KITABU" }] } },
    );
    expect(filterUnknownWords([facts("a\u{1F600}b")], { pattern: "^a.b$" })).toMatchObject({
      value: { words: [{}] },
    });
  });

  it("returns an invalid pattern as an error, never a throw", () => {
    for (const pattern of ["(", "[a-", "\\p{Nope}", "a{2,1}"]) {
      const r = filterUnknownWords(words, { pattern });
      expect(r).toMatchObject({ ok: false, error: { code: "bad_pattern" } });
    }
  });

  it("treats an empty pattern as no pattern", () => {
    const r = filterUnknownWords(words, { pattern: "" });
    if (!r.ok) throw new Error("unexpected");
    expect(r.value.words).toHaveLength(2);
  });

  it("keeps no state between words (no g flag)", () => {
    const t = compileWordPattern({ pattern: "a" });
    if (!t.ok) throw new Error("unexpected");
    expect([t.value("a"), t.value("a"), t.value("a")]).toEqual([true, true, true]);
  });
});

describe("scripts", () => {
  it("takes the script of a tag, else the likely one", () => {
    expect(scriptsOfTags(["sr-Latn"])).toEqual(["Latn"]);
    expect(scriptsOfTags(["swh"])).toEqual(["Latn"]);
    expect(scriptsOfTags(["ru"])).toEqual(["Cyrl"]);
    expect(scriptsOfTags(["not a tag"])).toEqual([]);
  });

  it("maps ISO 15924 codes that are not Unicode scripts to names a regular expression takes, for zh, ja, ko and yue", () => {
    expect(scriptsOfTags(["zh"])).toEqual(["Han"]);
    expect(scriptsOfTags(["yue"])).toEqual(["Han"]);
    expect(scriptsOfTags(["ja"]).sort()).toEqual(["Han", "Hiragana", "Katakana"]);
    expect(scriptsOfTags(["ko"]).sort()).toEqual(["Han", "Hangul"]);
    expect(unicodeScriptNames("Hant")).toEqual(["Han"]);
    // Neither an unknown code nor a made-up one throws; both give nothing.
    expect(unicodeScriptNames("Qaaa")).toEqual([]);
    expect(unicodeScriptNames("nonsense")).toEqual([]);
    expect(scriptClass(["Han", "Bogus"])).toBe("\\p{Script=Han}");
    for (const tag of ["zh", "zh-Hant", "ja", "ko", "yue", "sr", "ta", "swh"]) {
      const names = scriptsOfTags([tag]);
      expect(names.length, tag).toBeGreaterThan(0);
      expect(() => new RegExp(`[${scriptClass(names)}]`, "u"), tag).not.toThrow();
    }
  });

  it("calls a word outside by the mapped scripts for zh, ja, ko and yue, without throwing", () => {
    expect(outsideScript("你好", scriptsOfTags(["zh"]))).toBe(false);
    expect(outsideScript("你好", scriptsOfTags(["yue"]))).toBe(false);
    expect(outsideScript("ひらがな", scriptsOfTags(["ja"]))).toBe(false);
    expect(outsideScript("カタカナ", scriptsOfTags(["ja"]))).toBe(false);
    expect(outsideScript("한글", scriptsOfTags(["ko"]))).toBe(false);
    expect(outsideScript("hello", scriptsOfTags(["ja"]))).toBe(true);
    expect(passesPrescreen("你好", scriptsOfTags(["zh"]))).toBe(true);
  });

  it("calls a word outside only when none of its letters is in the script", () => {
    expect(outsideScript("привет", ["Latn"])).toBe(true);
    expect(outsideScript("kitabu", ["Latn"])).toBe(false);
    expect(outsideScript("niño", ["Latn"])).toBe(false);
    expect(outsideScript("kitabu-2", ["Latn"])).toBe(false);
    expect(outsideScript("kitаbu", ["Latn"])).toBe(false); // Cyrillic а among Latin: a look-alike, not another language
    expect(outsideScript("123", ["Latn"])).toBe(false);
    expect(outsideScript("привет", [])).toBe(false);
  });
});

describe("classifyOwnWords", () => {
  const verdict = (status: CheckVerdict["status"]): CheckVerdict => ({ status });
  const verdicts = (table: Record<string, CheckVerdict["status"]>) => async (words: string[]) => ({
    ok: true as const,
    value: new Map(words.map((w) => [w, verdict(table[w] ?? "misspelled")])),
  });

  it("asks other languages only about rejected words: an `ignored` verdict from PanGloss's word lists is class ignored and is not offered to them", async () => {
    const asked: string[][] = [];
    const sent: string[] = [];
    const r = await classifyOwnWords(["nyumba", "kitabu", "livre", "kalamu", "привет", "jina"], {
      verdicts: async (words) => {
        sent.push(...words);
        return verdicts({
          nyumba: "accepted",
          привет: "other-script",
          kalamu: "ignored",
          jina: "accepted",
        })(words);
      },
      acceptors: [
        {
          label: "French",
          async accepts(words) {
            asked.push([...words]);
            return { ok: true, value: new Set(words.filter((w) => w === "livre")) };
          },
        },
      ],
    });
    if (!r.ok) throw new Error("unexpected");
    expect(Object.fromEntries(r.value)).toEqual({
      nyumba: "accepted",
      kitabu: "unknown",
      livre: "other-language",
      kalamu: "ignored",
      привет: "other-language",
      jina: "accepted",
    });
    // The grammar is asked about every word with a letter, the ignored one included: PanGloss answers it.
    expect(sent).toContain("kalamu");
    expect(asked).toEqual([["kitabu", "livre"]]);
  });

  it("asks the grammar about a word wholly in another script, and reads its `other-script` as other language (#448)", async () => {
    const sent: string[] = [];
    const r = await classifyOwnWords(["kitabu", "привет"], {
      verdicts: async (words) => {
        sent.push(...words);
        return {
          ok: true as const,
          value: new Map(
            words.map((w) => [
              w,
              { status: w === "привет" ? ("other-script" as const) : ("misspelled" as const) },
            ]),
          ),
        };
      },
      acceptors: [],
    });
    if (!r.ok) throw new Error("unexpected");
    expect(sent).toEqual(["kitabu", "привет"]);
    expect(r.value.get("привет")).toBe("other-language");
    expect(r.value.get("kitabu")).toBe("unknown");
  });

  it("sends a whole-word look-alike to the grammar and leaves its wrong-script undecided, not other language (vern#198)", async () => {
    const sent: string[] = [];
    const r = await classifyOwnWords(["реро"], {
      verdicts: async (words) => {
        sent.push(...words);
        return {
          ok: true as const,
          value: new Map(words.map((w) => [w, { status: "wrong-script" as const }])),
        };
      },
      acceptors: [],
    });
    if (!r.ok) throw new Error("unexpected");
    expect(sent).toEqual(["реро"]);
    expect(r.value.get("реро")).toBe("undecided");
  });

  it("does not ask about a word with no letter (it is never other-script)", async () => {
    const sent: string[] = [];
    const r = await classifyOwnWords(["kitabu", "123", "___"], {
      verdicts: async (words) => {
        sent.push(...words);
        return {
          ok: true as const,
          value: new Map(words.map((w) => [w, { status: "misspelled" as const }])),
        };
      },
      acceptors: [],
    });
    if (!r.ok) throw new Error("unexpected");
    expect(sent).toEqual(["kitabu"]);
    expect(r.value.get("123")).toBe("undecided");
  });

  it("passes an acceptor's error on", async () => {
    const r = await classifyOwnWords(["a"], {
      verdicts: verdicts({}),
      acceptors: [
        {
          label: "x",
          accepts: async () => ({ ok: false, error: { code: "boom", message: "boom" } }),
        },
      ],
    });
    expect(r).toMatchObject({ ok: false, error: { code: "boom" } });
  });
});

describe("prescreen", () => {
  const tamil = scriptsOfTags(["ta"]);

  it("removes Latin words, code identifiers, digits and punctuation for a Tamil project", () => {
    const words = ["செல்", "hello", "foo_bar", "camelCaseId", "2024", "---", "_", "வந்தான்"];
    expect(prescreen(words, tamil)).toEqual({ kept: ["செல்", "வந்தான்"], removed: 6 });
  });

  it("keeps a word that mixes scripts: PanGloss reports it as wrong-script", () => {
    expect(passesPrescreen("செல்a", tamil)).toBe(true);
    expect(passesPrescreen("செல்1", tamil)).toBe(true);
  });

  it("keeps Latin words for a Latin project, and every word with a letter when the script is unknown", () => {
    expect(prescreen(["baca", "2024", "செல்"], scriptsOfTags(["swh"]))).toEqual({
      kept: ["baca"],
      removed: 2,
    });
    expect(prescreen(["baca", "செல்", "7"], [])).toEqual({ kept: ["baca", "செல்"], removed: 1 });
  });
});
