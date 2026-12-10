import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  installSample,
  isFieldWorksFolder,
  parseSamplePin,
  type SamplePin,
  sampleUrl,
} from "./sample-grammar.ts";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "vern-sample-"));

const LICENCE = "Sample licence text\n";
const SOURCES = "sources:\n  - name: tam corpus\n    licence: CC-BY-4.0\n";

/** A fake release zip: the fixed scheme's `<lang>/` folder, unless `files` says otherwise. */
async function makeZip(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, body] of Object.entries(files)) zip.file(name, body);
  return zip.generateAsync({ type: "nodebuffer" });
}
const goodFiles = {
  "tam/project/tam.pangloss.json": "{}",
  "tam/guide/intro.fw.md": "# intro",
  "tam/SOURCES.yaml": SOURCES,
  "tam/README.md": "readme",
  "tam/LICENSE": LICENCE,
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function pinFor(
  zip: Buffer,
  over: Partial<Extract<SamplePin, { status: "pinned" }>> = {},
): SamplePin {
  return {
    schema: 1,
    repo: "johnml1135/motif-sample-grammars",
    lang: "tam",
    status: "pinned",
    tag: "tam-v0.1.0",
    asset: "tam-v0.1.0.zip",
    sha256: sha(zip),
    size: zip.length,
    ...over,
  };
}

/** The network seam: `fetch` answers the release URL with the fake zip and records what was asked. */
function stub(zip: Buffer, status = 200) {
  const urls: string[] = [];
  const fetchStub = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(status === 200 ? new Uint8Array(zip) : null, { status });
  }) as typeof fetch;
  return { fetch: fetchStub, urls };
}

describe("vern-sample.pin.json", () => {
  const pin = parseSamplePin(readFileSync(join(here, "../../../vern-sample.pin.json"), "utf8"));
  it("is well formed (unpinned or pinned)", () => {
    expect(pin.repo).toBe("johnml1135/motif-sample-grammars");
    if (pin.status === "pinned") {
      expect(pin.tag).toMatch(new RegExp(`^${pin.lang}-v\\d+\\.\\d+\\.\\d+$`));
      expect(pin.asset).toBe(`${pin.tag}.zip`);
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
    } else {
      expect(pin.reason).toMatch(/no sample pinned/);
    }
  });
  it("rejects malformed pins", () => {
    const ok = {
      schema: 1,
      repo: "a/b",
      lang: "tam",
      status: "pinned",
      tag: "tam-v1.0.0",
      asset: "tam-v1.0.0.zip",
      sha256: "a".repeat(64),
      size: 5,
    };
    expect(parseSamplePin(JSON.stringify(ok)).status).toBe("pinned");
    for (const bad of [
      { ...ok, schema: 2 },
      { ...ok, tag: "v1.0.0" },
      { ...ok, tag: "swh-v1.0.0" },
      { ...ok, asset: "other.zip" },
      { ...ok, sha256: "abc" },
      { ...ok, size: 0 },
      { ...ok, lang: "../x", tag: "../x-v1.0.0", asset: "../x-v1.0.0.zip" },
      { schema: 1, repo: "a/b", lang: "tam", status: "pinned" },
    ]) {
      expect(() => parseSamplePin(JSON.stringify(bad))).toThrow();
    }
  });
  it("builds the release URL from the fixed scheme", () => {
    expect(sampleUrl(pinFor(Buffer.from("x")) as Extract<SamplePin, { status: "pinned" }>)).toBe(
      "https://github.com/johnml1135/motif-sample-grammars/releases/download/tam-v0.1.0/tam-v0.1.0.zip",
    );
  });
});

describe("installSample", () => {
  it("downloads, verifies and unzips into the chosen folder; returns licence and provenance", async () => {
    const zip = await makeZip(goodFiles);
    const dest = tmp();
    const net = stub(zip);
    const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: net.fetch });
    if (r.kind !== "installed") throw new Error(JSON.stringify(r));
    expect(net.urls).toEqual([sampleUrl(pinFor(zip) as never)]);
    expect(r.dir).toBe(join(dest, "tam-v0.1.0", "tam"));
    expect(readFileSync(join(r.dir, "project", "tam.pangloss.json"), "utf8")).toBe("{}");
    expect(r.licence).toBe(LICENCE);
    expect(r.sources).toBe(SOURCES);
    expect(r.licencePath).toBe(join(r.dir, "LICENSE"));
    expect(r.sourcesPath).toBe(join(r.dir, "SOURCES.yaml"));
    expect(readdirSync(join(dest, "tam-v0.1.0"))).toEqual(["tam"]);
  });

  it("refuses a sha256 mismatch with a message that names both hashes, and installs nothing", async () => {
    const zip = await makeZip(goodFiles);
    const other = await makeZip({ ...goodFiles, "tam/README.md": "README" });
    const dest = tmp();
    const r = await installSample({
      pin: pinFor(zip),
      destDir: dest,
      fetch: stub(other).fetch,
    });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("hash-mismatch");
    expect(r.message).toContain(sha(other));
    expect(r.message).toContain(sha(zip));
    expect(r.message).toMatch(/not installed/);
    expect(readdirSync(dest)).toEqual([]);
  });

  it("refuses a zip entry that escapes <lang>/ (zip-slip)", async () => {
    for (const evil of ["tam/../../evil.txt", "../evil.txt", "/abs/evil.txt", "tam/..\\evil.txt"]) {
      const zip = await makeZip({ ...goodFiles, [evil]: "x" });
      const dest = tmp();
      const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
      if (r.kind !== "refused") throw new Error(`${evil}: ${JSON.stringify(r)}`);
      expect(["unsafe-entry", "wrong-top-level"]).toContain(r.reason);
      expect(readdirSync(dest)).toEqual([]);
      expect(existsSync(join(dest, "..", "evil.txt"))).toBe(false);
    }
  });

  it("refuses a zip whose top level is not exactly <lang>/", async () => {
    const cases: Record<string, Record<string, string>> = {
      "other folder": { "swh/LICENSE": LICENCE, "swh/SOURCES.yaml": SOURCES },
      "two folders": { ...goodFiles, "extra/file.txt": "x" },
      "loose file": { ...goodFiles, "stray.txt": "x" },
      "no folder": { LICENSE: LICENCE, "SOURCES.yaml": SOURCES },
      "prefix only": { "tamil/LICENSE": LICENCE, "tamil/SOURCES.yaml": SOURCES },
    };
    for (const [label, files] of Object.entries(cases)) {
      const zip = await makeZip(files);
      const dest = tmp();
      const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
      if (r.kind !== "refused") throw new Error(`${label}: ${JSON.stringify(r)}`);
      expect(r.reason, label).toBe("wrong-top-level");
      expect(readdirSync(dest), label).toEqual([]);
    }
  });

  it("refuses a release without LICENSE or SOURCES.yaml, since both are shown to the person", async () => {
    const { "tam/LICENSE": _l, ...noLicence } = goodFiles;
    const zip = await makeZip(noLicence);
    const dest = tmp();
    const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("missing-provenance");
    expect(readdirSync(dest)).toEqual([]);
  });

  it("never installs into a FieldWorks projects folder", async () => {
    const zip = await makeZip(goodFiles);
    const fw = tmp();
    const inside = join(fw, "sub");
    mkdirSync(inside);
    const net = stub(zip);
    for (const dest of [fw, inside]) {
      const r = await installSample({
        pin: pinFor(zip),
        destDir: dest,
        fetch: net.fetch,
        fieldWorksFolders: [fw],
      });
      if (r.kind !== "refused") throw new Error(JSON.stringify(r));
      expect(r.reason).toBe("inside-fieldworks");
    }
    expect(net.urls).toEqual([]); // refused before any download
    expect(readdirSync(fw)).toEqual(["sub"]);
    expect(readdirSync(inside)).toEqual([]);
  });

  it("recognises the FieldWorks default folders on every platform's spelling", () => {
    expect(isFieldWorksFolder("C:\\ProgramData\\SIL\\FieldWorks\\Projects\\x", [])).toBe(true);
    expect(isFieldWorksFolder("c:/programdata/sil/fieldworks/projects", [])).toBe(true);
    expect(isFieldWorksFolder("/mnt/c/ProgramData/SIL/FieldWorks/Projects/a", [])).toBe(true);
    expect(isFieldWorksFolder("/home/u/store/vern", [])).toBe(false);
    expect(isFieldWorksFolder("/home/u/projs/sub", ["/home/u/projs"])).toBe(true);
    expect(isFieldWorksFolder("/home/u/projs2", ["/home/u/projs"])).toBe(false);
    expect(isFieldWorksFolder("/anything", [""])).toBe(false);
  });

  it("says plainly when no sample is pinned, and does not touch the network or disk", async () => {
    const dest = tmp();
    let called = false;
    const r = await installSample({
      pin: parseSamplePin(readFileSync(join(here, "../../../vern-sample.pin.json"), "utf8")),
      destDir: dest,
      fetch: (async () => {
        called = true;
        return new Response(null, { status: 500 });
      }) as typeof fetch,
    });
    // The committed pin is unpinned until the first tag exists.
    if (r.kind === "installed") return;
    expect(r.kind).toBe("unpinned");
    expect(r.message).toMatch(/no sample pinned in this build/);
    expect(called).toBe(false);
    expect(readdirSync(dest)).toEqual([]);
  });

  it("reports an HTTP failure as a download refusal", async () => {
    const zip = await makeZip(goodFiles);
    const dest = tmp();
    const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip, 404).fetch });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("download");
    expect(r.message).toMatch(/404/);
  });

  it("refuses a body longer than the pinned size", async () => {
    const zip = await makeZip(goodFiles);
    const dest = tmp();
    const r = await installSample({
      pin: pinFor(zip, { size: 10 }),
      destDir: dest,
      fetch: stub(zip).fetch,
    });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("download");
  });

  it("replaces an earlier install of the same tag", async () => {
    const zip = await makeZip(goodFiles);
    const dest = tmp();
    for (let i = 0; i < 2; i++) {
      const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
      expect(r.kind).toBe("installed");
    }
    expect(readdirSync(dest)).toEqual(["tam-v0.1.0"]);
  });
});
