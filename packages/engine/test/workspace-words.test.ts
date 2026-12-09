import { describe, expect, it } from "vitest";
import { type CatalogProject, FakeEngine, workspaceWordforms } from "../src/index.ts";

const SWH = "/cache/swh.fwdata";
const IND = "/cache/ind.fwdata";
const catalog: CatalogProject[] = [
  { project: SWH, vernacular: ["swh"] },
  { project: IND, vernacular: ["id"] },
];
const text =
  '<r><p xml:lang="swh">kitabu kitabu</p><p xml:lang="id">buku</p><p xml:lang="fr">livre</p></r>';
const file = { path: "m.xml", text };

async function run(over: { maxWordforms?: number; signal?: AbortSignal } = {}) {
  const asked: string[] = [];
  const r = await workspaceWordforms([file], {
    routing: {
      catalog,
      defaultProject: SWH,
      sources: () => ({ default: "swh" }),
      async segmenterOf(project) {
        asked.push(project);
        const e = new FakeEngine({ analyses: {}, known: [] });
        await e.loadProject(project);
        return { ok: true, value: e };
      },
    },
    ...over,
  });
  return { r, asked };
}

describe("workspaceWordforms", () => {
  it("groups wordforms by the project their span routes to, and reads unrouted spans with the default project", async () => {
    const { r } = await run();
    if (!r.ok) throw new Error("unexpected");
    const by = (p: string | undefined) =>
      [...(r.value.groups.find((g) => g.project === p)?.wordforms ?? [])].map(([w, o]) => [
        w,
        o.count,
      ]);
    expect(by(SWH)).toEqual([["kitabu", 2]]);
    expect(by(IND)).toEqual([["buku", 1]]);
    expect(by(undefined)).toEqual([["livre", 1]]);
    expect(r.value.unrouted.get("m.xml")).toBe(1);
  });

  it("shares one wordform cap and counts what it left out", async () => {
    const { r } = await run({ maxWordforms: 2 });
    if (!r.ok) throw new Error("unexpected");
    const kept = r.value.groups.flatMap((g) => [...g.wordforms.keys()]);
    expect(kept).toHaveLength(2);
    expect(r.value.truncated).toBe(1);
  });

  it("shares the cap fairly, so an early project cannot starve a later one", async () => {
    const many = {
      path: "m.xml",
      text: '<r><p xml:lang="swh">a1 a2 a3 a4 a5 a6</p><p xml:lang="id">buku</p></r>',
    };
    const asked = new FakeEngine({ analyses: {}, known: [] });
    await asked.loadProject("x");
    const r = await workspaceWordforms([many], {
      routing: {
        catalog,
        defaultProject: SWH,
        sources: () => ({ default: "swh" }),
        segmenterOf: async () => ({ ok: true, value: asked }),
      },
      maxWordforms: 3,
    });
    if (!r.ok) throw new Error("unexpected");
    expect([...(r.value.groups.find((g) => g.project === IND)?.wordforms.keys() ?? [])]).toEqual([
      "buku",
    ]);
    expect(r.value.groups.flatMap((g) => [...g.wordforms.keys()])).toHaveLength(3);
    expect(r.value.truncated).toBe(4);
  });

  it("is cancelled by its signal", async () => {
    const c = new AbortController();
    c.abort();
    const { r } = await run({ signal: c.signal });
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });
});
