import { describe, expect, it } from "vitest";
import {
  type CatalogProject,
  FakeEngine,
  routedWordAtOffset,
  routedWordsOfText,
  type WordRouting,
} from "../src/index.ts";

const SWH = "/cache/swh.fwdata";
const IND = "/cache/ind.fwdata";
const catalog: CatalogProject[] = [
  { project: SWH, vernacular: ["swh"] },
  { project: IND, vernacular: ["id"] },
];
const text =
  '<r><p xml:lang="swh">kitabu</p><p xml:lang="id">buku</p><p xml:lang="fr">livre</p></r>';
const file = { path: "m.xml", text };

async function routing(extra: Partial<WordRouting> = {}) {
  const asked: string[] = [];
  const engines = new Map<string, FakeEngine>();
  const r: WordRouting = {
    catalog,
    defaultProject: SWH,
    sources: () => ({ default: "swh" }),
    async segmenterOf(project) {
      asked.push(project);
      const e = new FakeEngine({ analyses: {}, known: [] });
      await e.loadProject(project);
      engines.set(project, e);
      return { ok: true, value: e };
    },
    ...extra,
  };
  return { r, asked };
}

describe("words routed by their span's language (#95)", () => {
  it("gives the word under the cursor and the project of its span, asking only that project", async () => {
    const { r, asked } = await routing();
    const at = (w: string) => routedWordAtOffset(file, text.indexOf(w) + 1, { routing: r });
    expect(await at("buku")).toEqual({
      ok: true,
      value: {
        word: {
          text: "buku",
          start: text.indexOf("buku"),
          end: text.indexOf("buku") + 4,
          project: IND,
        },
      },
    });
    expect(asked).toEqual([IND]);
    expect(await at("kitabu")).toMatchObject({ value: { word: { project: SWH } } });
  });

  it("carries the project's own tag for the span's language, so a check is made in that language", async () => {
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: ["swh", "swh-Latn"] }],
      sources: () => ({ default: "swh" }),
    });
    const got = await routedWordsOfText(
      {
        path: "m.xml",
        text: '<r><p xml:lang="swh-Latn">kitabu</p><p xml:lang="swh">vitabu</p></r>',
      },
      { routing: r },
    );
    expect(got.ok && got.value.words.map((w) => [w.text, w.lang])).toEqual([
      ["kitabu", "swh-Latn"],
      ["vitabu", "swh"],
    ]);
  });

  it("finds no word in a span no project matches, and says so", async () => {
    const { r, asked } = await routing();
    const got = await routedWordAtOffset(file, text.indexOf("livre") + 1, { routing: r });
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
    expect(asked).toEqual([]);
  });

  it("never matches across scripts: sr-Latn text is not the Cyrillic project's", async () => {
    const { r } = await routing({
      catalog: [{ project: "cyr", vernacular: ["sr-Cyrl"] }],
      defaultProject: "cyr",
    });
    const t = '<p xml:lang="sr-Latn">knjiga</p>';
    const got = await routedWordAtOffset({ path: "s.xml", text: t }, t.indexOf("knjiga") + 1, {
      routing: r,
    });
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
  });

  it("a tie goes to the open project", async () => {
    const { r } = await routing({
      catalog: [
        { project: IND, vernacular: ["id"] },
        { project: SWH, vernacular: ["id"] },
      ],
    });
    const got = await routedWordAtOffset(file, text.indexOf("buku") + 1, { routing: r });
    expect(got).toMatchObject({ value: { word: { project: SWH } } });
  });

  it("selection words carry their projects, in file order, and count the unrouted spans", async () => {
    const { r, asked } = await routing();
    const got = await routedWordsOfText(file, { routing: r });
    expect(got.ok && got.value.words.map((w) => [w.text, w.project])).toEqual([
      ["kitabu", SWH],
      ["buku", IND],
    ]);
    expect(got.ok && got.value.unrouted).toBe(1);
    expect(asked.sort()).toEqual([IND, SWH]);
  });

  it("a project that cannot be reached is the error, not a skipped word", async () => {
    const { r } = await routing({
      segmenterOf: async () => ({ ok: false, error: { code: "no_project", message: "gone" } }),
    });
    const got = await routedWordAtOffset(file, text.indexOf("buku") + 1, { routing: r });
    expect(got).toEqual({ ok: false, error: { code: "no_project", message: "gone" } });
  });
});

describe("a project with no vernacular writing system (no language sources)", () => {
  it("sends every span to the open project", async () => {
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: [] }],
      defaultProject: SWH,
    });
    const { sources: _, ...bare } = r;
    const got = await routedWordAtOffset(file, text.indexOf("livre") + 1, { routing: bare });
    expect(got).toMatchObject({ ok: true, value: { word: { text: "livre", project: SWH } } });
  });
});

describe("no language sources with several projects", () => {
  it("routes nothing, as routed search does, rather than sending every span to the open project", async () => {
    const { r, asked } = await routing();
    const { sources: _, ...bare } = r;
    const got = await routedWordAtOffset(file, text.indexOf("buku") + 1, { routing: bare });
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
    expect(asked).toEqual([]);
  });
});
