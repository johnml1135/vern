import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installSample } from "./sample-grammar.ts";
import {
  OPEN_FOLDER,
  OPEN_GUIDE,
  offerSample,
  type SampleUi,
  sampleFiles,
  USE_NOW,
} from "./sample-onboarding.ts";
import { makeZip } from "./zip.fixture.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "vern-onboard-"));

/** A release zip with the real layout; `extra` adds files (a corpus, a Guide introduction). */
async function installed(extra: Record<string, string> = {}) {
  const files: Record<string, string> = {
    "tam/project/tam.fwdata": "<languageproject/>",
    "tam/SOURCES.yaml": "sources: []\n",
    "tam/LICENSE": "licence\n",
    ...extra,
  };
  const zip = makeZip(
    Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) })),
  );
  const result = await installSample({
    pin: {
      schema: 1,
      repo: "johnml1135/motif-sample-grammars",
      lang: "tam",
      status: "pinned",
      tag: "tam-v0.1.0",
      asset: "tam-v0.1.0.zip",
      sha256: createHash("sha256").update(zip).digest("hex"),
    },
    destDir: tmp(),
    fetch: (async () => new Response(new Uint8Array(zip))) as typeof fetch,
  });
  if (result.kind !== "installed") throw new Error(result.message);
  return result.dir;
}

function harness(
  clicks: (string | undefined)[],
  pick: (p: string) => string | undefined = (p) => p,
) {
  const calls: string[] = [];
  const offers: { message: string; buttons: string[] }[] = [];
  const queue = [...clicks];
  const ui: SampleUi = {
    offer: async (message, ...buttons) => {
      offers.push({ message, buttons });
      return queue.shift();
    },
    pickProject: async (path) => {
      calls.push(`pick ${path}`);
      return pick(path);
    },
    openFile: async (path) => void calls.push(`file ${path}`),
    openUntitled: async (content) => void calls.push(`untitled ${content}`),
    revealFolder: async (path) => void calls.push(`reveal ${path}`),
  };
  return { ui, calls, offers };
}

describe("after a sample installs (#222)", () => {
  it("'Use this grammar now' picks the sample's project and opens a few lines to try, unsaved", async () => {
    const dir = await installed();
    const h = harness([USE_NOW]);
    const out = await offerSample({ dir, lang: "tam", tag: "tam-v0.1.0" }, h.ui, () => {});
    const project = join(dir, "project", "tam.fwdata");
    expect(out).toEqual({ kind: "used", project, text: "generated" });
    expect(h.offers[0]?.buttons).toEqual([USE_NOW, OPEN_FOLDER]);
    expect(h.calls[0]).toBe(`pick ${project}`);
    expect(h.calls[1]).toMatch(/^untitled .*நான்/s);
    // Nothing is written inside the downloaded project.
    expect(h.calls).toHaveLength(2);
    expect(readFileSync(project, "utf8")).toBe("<languageproject/>");
  });

  it("a sample's own corpus file is opened instead, and its Guide introduction is offered after", async () => {
    const dir = await installed({
      "tam/corpus/b.txt": "b",
      "tam/corpus/a.txt": "a",
      "tam/guide/intro.fw.md": "# intro",
    });
    const h = harness([USE_NOW, OPEN_GUIDE]);
    const out = await offerSample({ dir, lang: "tam", tag: "tam-v0.1.0" }, h.ui, () => {});
    expect(out).toMatchObject({ kind: "used", text: "corpus" });
    expect(h.calls).toEqual([
      `pick ${join(dir, "project", "tam.fwdata")}`,
      `file ${join(dir, "corpus", "a.txt")}`,
      `file ${join(dir, "guide", "intro.fw.md")}`,
    ]);
    expect(h.offers[1]?.buttons).toEqual([OPEN_GUIDE]);
  });

  it("declining the Guide, dismissing, or a refused project opens nothing more", async () => {
    const dir = await installed({ "tam/guide/intro.fw.md": "# intro" });
    const declined = harness([USE_NOW, undefined]);
    await offerSample({ dir, lang: "tam", tag: "t" }, declined.ui, () => {});
    expect(declined.calls.filter((c) => c.startsWith("file"))).toEqual([]);

    const dismissed = harness([undefined]);
    expect(await offerSample({ dir, lang: "tam", tag: "t" }, dismissed.ui, () => {})).toEqual({
      kind: "not-used",
    });
    expect(dismissed.calls).toEqual([]);

    const refused = harness([USE_NOW], () => undefined);
    expect(await offerSample({ dir, lang: "tam", tag: "t" }, refused.ui, () => {})).toEqual({
      kind: "not-used",
    });
    expect(refused.calls).toEqual([`pick ${join(dir, "project", "tam.fwdata")}`]);
  });

  it("Open folder reveals the sample and picks nothing", async () => {
    const dir = await installed();
    const h = harness([OPEN_FOLDER]);
    await offerSample({ dir, lang: "tam", tag: "t" }, h.ui, () => {});
    expect(h.calls).toEqual([`reveal ${dir}`]);
  });

  it("a sample with no project offers only the folder and says so in the log", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "project"));
    const lines: string[] = [];
    const h = harness([undefined]);
    await offerSample({ dir, lang: "tam", tag: "t" }, h.ui, (l) => lines.push(l));
    expect(h.offers[0]?.buttons).toEqual([OPEN_FOLDER]);
    expect(lines[0]).toMatch(/no \.fwdata/);
  });

  it("prefers <lang>.fwdata when the project folder holds more than one", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "project"));
    writeFileSync(join(dir, "project", "a.fwdata"), "");
    writeFileSync(join(dir, "project", "tam.fwdata"), "");
    expect((await sampleFiles(dir, "tam")).project).toBe(join(dir, "project", "tam.fwdata"));
  });
});
