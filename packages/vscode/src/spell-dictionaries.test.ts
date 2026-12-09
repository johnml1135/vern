import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SpellDictionaries } from "./spell-dictionaries.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function make(setting: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "vern-sd-"));
  dirs.push(dir);
  return new SpellDictionaries({ storageDir: dir, setting: () => setting });
}
const bytes = new TextEncoder().encode("x\n");

describe("SpellDictionaries", () => {
  it("uses the grammar by default and an override beats it", () => {
    const s = make({ en: "dictionary", fr: "off" });
    expect(s.sourceOf("sw")).toBe("grammar");
    expect(s.sourceOf("fr")).toBe("off");
    expect(s.sourceOf("en")).toBe("unchecked");
    s.store.addUser("en", bytes, bytes);
    expect(s.sourceOf("en")).toBe("dictionary");
  });

  it("falls to an installed dictionary, else unchecked, where there is no grammar", () => {
    const s = make({});
    expect(s.sourceOf("en", false)).toBe("unchecked");
    s.store.addUser("en", bytes, bytes);
    expect(s.sourceOf("en", false)).toBe("dictionary");
  });

  it("hands over every installed pack except those a language setting sends elsewhere", () => {
    const s = make({ de: "grammar", fr: "off" });
    for (const t of ["en", "de", "fr", "sw"]) s.store.addUser(t, bytes, bytes);
    expect(
      s
        .packs()
        .map((p) => p.language)
        .sort(),
    ).toEqual(["en", "sw"]);
  });

  it("routes a language to its pinned dictionary tag, an installed user pack, else nothing", () => {
    const s = make({});
    expect(s.tagOf(["en-NZ"])).toBe("en");
    expect(s.tagOf(["xx-unknown", "fr"])).toBe("fr");
    expect(s.tagOf(["xx-unknown"])).toBeUndefined();
    s.store.addUser("xx-unknown", bytes, bytes);
    expect(s.tagOf(["xx-unknown"])).toBe("xx-unknown");
  });

  it("shows the licence, package and size before a download", () => {
    const s = make({});
    const d = s.entryFor("en-GB");
    expect(d).toBeDefined();
    if (!d) return;
    const text = s.licenceNotice(d);
    expect(text).toContain(d.licence);
    expect(text).toContain(`${d.package} ${d.version}`);
  });
});

describe("SpellDictionaries.offer (first need of a dictionary)", () => {
  const handlers = (answer: "yes" | "no" | undefined) => {
    const calls = { ask: 0, install: 0, notes: [] as string[] };
    return {
      calls,
      h: {
        ask: async () => {
          calls.ask++;
          return answer;
        },
        install: async () => {
          calls.install++;
        },
        note: (l: string) => calls.notes.push(l),
      },
    };
  };
  const mem = () => {
    let v: string[] = [];
    return {
      get: () => v,
      set: (t: readonly string[]) => {
        v = [...t];
      },
    };
  };
  const dirFor = (setting: unknown, declined = mem()) => {
    const dir = mkdtempSync(join(tmpdir(), "vern-sd-"));
    dirs.push(dir);
    return new SpellDictionaries({ storageDir: dir, setting: () => setting, declined });
  };

  it("prompts once per language however many files ask, and installs on yes", async () => {
    const s = dirFor({});
    const { calls, h } = handlers("yes");
    expect(s.offer("en", h)).toBe(true);
    expect(s.offer("en", h)).toBe(true);
    expect(s.offer("en", h)).toBe(true);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.ask).toBe(1);
    expect(calls.install).toBe(1);
  });

  it("remembers a no across sessions, says it once and does not ask again", async () => {
    const store = mem();
    const first = dirFor({}, store);
    const a = handlers("no");
    first.offer("en", a.h);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.get()).toEqual(["en"]);
    expect(a.calls.notes).toHaveLength(1);
    first.offer("en", a.h);
    expect(a.calls.ask).toBe(1);

    const next = dirFor({}, store);
    const b = handlers("yes");
    expect(next.offer("en", b.h)).toBe(true);
    next.offer("en", b.h);
    await new Promise((r) => setTimeout(r, 0));
    expect(b.calls.ask).toBe(0);
    expect(b.calls.notes).toHaveLength(1);
    next.accepted("en");
    expect(store.get()).toEqual([]);
  });

  it("two declines in one run both persist", async () => {
    const store = mem();
    const s = dirFor({}, store);
    const { h } = handlers("no");
    s.offer("en", h);
    s.offer("fr", h);
    await new Promise((r) => setTimeout(r, 0));
    expect([...store.get()].sort()).toEqual(["en", "fr"]);
  });

  it("does not read a language set to off", () => {
    const s = dirFor({ en: "off" });
    expect(s.tagOf(["en", "fr"])).toBe("fr");
  });

  it("a dismissed prompt is not remembered but is not repeated this session", async () => {
    const store = mem();
    const s = dirFor({}, store);
    const { calls, h } = handlers(undefined);
    s.offer("en", h);
    await new Promise((r) => setTimeout(r, 0));
    s.offer("en", h);
    expect(calls.ask).toBe(1);
    expect(store.get()).toEqual([]);
  });

  it("offers nothing for a language with no pinned dictionary, an installed one, or a setting", () => {
    const s = dirFor({ fr: "off" });
    const { calls, h } = handlers("yes");
    expect(s.offer("xx-unknown", h)).toBe(false);
    expect(s.offer("fr", h)).toBe(false);
    s.store.addUser("en", bytes, bytes);
    expect(s.offer("en", h)).toBe(false);
    expect(calls.ask).toBe(0);
  });
});
