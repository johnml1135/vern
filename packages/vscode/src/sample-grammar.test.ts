import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  installSample,
  isFieldWorksFolder,
  parseSamplePin,
  readSamplePin,
  type SamplePin,
  sampleUrl,
} from "./sample-grammar.ts";
import { type ZipFile, makeZip as zipOf } from "./zip.fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "vern-sample-"));

const LICENCE = "Sample licence text\n";
const SOURCES = "sources:\n  - name: tam corpus\n    licence: CC-BY-4.0\n";

/** A fake release zip: the fixed scheme's `<lang>/` folder, unless `files` says otherwise. */
function makeZip(files: Record<string, string>, extra: ZipFile[] = []): Buffer {
  return zipOf([
    ...Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) })),
    ...extra,
  ]);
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
    repo: "johnml1135/pangloss-public-grammars",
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
    expect(pin.repo).toBe("johnml1135/pangloss-public-grammars");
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
    // size is not part of the rig's release scheme: optional, checked when present.
    const { size: _size, ...noSize } = ok;
    const parsed = parseSamplePin(JSON.stringify(noSize));
    expect(parsed.status === "pinned" && parsed.size).toBeUndefined();
    for (const bad of [
      { ...ok, schema: 2 },
      { ...ok, tag: "v1.0.0" },
      { ...ok, tag: "swh-v1.0.0" },
      { ...ok, asset: "other.zip" },
      { ...ok, sha256: "abc" },
      { ...ok, size: 0 },
      { ...ok, size: "5" },
      { ...ok, lang: "../x", tag: "../x-v1.0.0", asset: "../x-v1.0.0.zip" },
      { schema: 1, repo: "a/b", lang: "tam", status: "pinned" },
    ]) {
      expect(() => parseSamplePin(JSON.stringify(bad))).toThrow();
    }
  });
  it("builds the release URL from the fixed scheme", () => {
    expect(sampleUrl(pinFor(Buffer.from("x")) as Extract<SamplePin, { status: "pinned" }>)).toBe(
      "https://github.com/johnml1135/pangloss-public-grammars/releases/download/tam-v0.1.0/tam-v0.1.0.zip",
    );
  });
});

describe("installSample", () => {
  it("downloads, verifies and unzips into the chosen folder; returns licence and provenance", async () => {
    const zip = makeZip(goodFiles);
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
    const zip = makeZip(goodFiles);
    const other = makeZip({ ...goodFiles, "tam/README.md": "README" });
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
      const zip = makeZip({ ...goodFiles, [evil]: "x" });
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
      const zip = makeZip(files);
      const dest = tmp();
      const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
      if (r.kind !== "refused") throw new Error(`${label}: ${JSON.stringify(r)}`);
      expect(r.reason, label).toBe("wrong-top-level");
      expect(readdirSync(dest), label).toEqual([]);
    }
  });

  it("refuses a release without LICENSE or SOURCES.yaml, since both are shown to the person", async () => {
    const { "tam/LICENSE": _l, ...noLicence } = goodFiles;
    const zip = makeZip(noLicence);
    const dest = tmp();
    const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("missing-provenance");
    expect(readdirSync(dest)).toEqual([]);
  });

  it("never installs into a FieldWorks projects folder", async () => {
    const zip = makeZip(goodFiles);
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

  it("recognizes the FieldWorks default folders on every platform's spelling", async () => {
    expect(await isFieldWorksFolder("C:\\ProgramData\\SIL\\FieldWorks\\Projects\\x", [])).toBe(
      true,
    );
    expect(await isFieldWorksFolder("c:/programdata/sil/fieldworks/projects", [])).toBe(true);
    expect(await isFieldWorksFolder("/mnt/c/ProgramData/SIL/FieldWorks/Projects/a", [])).toBe(true);
    expect(await isFieldWorksFolder("/home/u/store/vern", [])).toBe(false);
    expect(await isFieldWorksFolder("/home/u/projs/sub", ["/home/u/projs"])).toBe(true);
    expect(await isFieldWorksFolder("/home/u/projs2", ["/home/u/projs"])).toBe(false);
    expect(await isFieldWorksFolder("/anything", [""])).toBe(false);
    // `..` segments are resolved before the check.
    expect(await isFieldWorksFolder("C:\\x\\..\\ProgramData\\SIL\\FieldWorks\\Projects", [])).toBe(
      true,
    );
    // Windows paths are case-insensitive; elsewhere an extra folder is case-sensitive.
    expect(await isFieldWorksFolder("D:\\FW\\Sub", ["d:\\fw"], true)).toBe(true);
    expect(await isFieldWorksFolder("/home/u/Projs", ["/home/u/projs"], false)).toBe(false);
  });

  it("says plainly when no sample is pinned, and does not touch the network or disk", async () => {
    const dest = tmp();
    let called = false;
    const unpinned = parseSamplePin(
      JSON.stringify({
        schema: 1,
        repo: "johnml1135/pangloss-public-grammars",
        lang: "tam",
        status: "unpinned",
        reason: "no sample pinned in this build: no tagged release yet",
      }),
    );
    const r = await installSample({
      pin: unpinned,
      destDir: dest,
      fetch: (async () => {
        called = true;
        return new Response(null, { status: 500 });
      }) as typeof fetch,
    });
    expect(r.kind).toBe("unpinned");
    if (r.kind !== "unpinned") return;
    expect(r.message).toMatch(/no sample pinned in this build/);
    expect(called).toBe(false);
    expect(readdirSync(dest)).toEqual([]);
  });

  it("reports an HTTP failure as a download refusal", async () => {
    const zip = makeZip(goodFiles);
    const dest = tmp();
    const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip, 404).fetch });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("download");
    expect(r.message).toMatch(/404/);
    expect(r.message).toMatch(/not found.*not be public yet.*Nothing was installed/s);
    expect(readdirSync(dest)).toEqual([]);
  });

  it("refuses a body longer than the pinned size", async () => {
    const zip = makeZip(goodFiles);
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
    const zip = makeZip(goodFiles);
    const dest = tmp();
    for (let i = 0; i < 2; i++) {
      const r = await installSample({ pin: pinFor(zip), destDir: dest, fetch: stub(zip).fetch });
      expect(r.kind).toBe("installed");
    }
    expect(readdirSync(dest)).toEqual(["tam-v0.1.0"]);
  });
});

describe("installSample archive hygiene", () => {
  const run = async (zip: Buffer, limits?: Parameters<typeof installSample>[0]["limits"]) => {
    const dest = tmp();
    const r = await installSample({
      pin: pinFor(zip),
      destDir: dest,
      fetch: stub(zip).fetch,
      limits,
    });
    expect(readdirSync(dest)).toEqual([]);
    return r;
  };
  const refused = (r: Awaited<ReturnType<typeof run>>) => {
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    return r;
  };

  it("refuses a duplicate entry name", async () => {
    const r = refused(
      await run(makeZip(goodFiles, [{ name: "tam/LICENSE", data: Buffer.from("again") }])),
    );
    expect(r.reason).toBe("bad-zip");
    expect(r.message).toMatch(/duplicate/);
  });
  it("refuses names that differ only in case", async () => {
    const r = refused(await run(makeZip({ ...goodFiles, "tam/license": "x" })));
    expect(r.reason).toBe("bad-zip");
    expect(r.message).toMatch(/only in case/);
  });
  it("refuses a symlink entry", async () => {
    const r = refused(
      await run(
        makeZip(goodFiles, [{ name: "tam/link", data: Buffer.from("/etc"), symlink: true }]),
      ),
    );
    expect(r.reason).toBe("unsafe-entry");
  });
  it("refuses an entry declared over the entry limit before inflating it", async () => {
    const r = refused(
      await run(
        makeZip(goodFiles, [
          { name: "tam/big.bin", data: Buffer.from("x"), declaredSize: 2 ** 31 },
        ]),
      ),
    );
    expect(r.reason).toBe("bad-zip");
    expect(r.message).toMatch(/larger than/);
  });
  it("refuses a deflate bomb that lies about its size", async () => {
    const bomb = makeZip(goodFiles, [
      { name: "tam/bomb.bin", data: Buffer.alloc(8 * 1024 * 1024), declaredSize: 1024 },
    ]);
    expect(refused(await run(bomb)).reason).toBe("bad-zip");
  });
  it("refuses too many entries before reading any", async () => {
    const many = makeZip(
      goodFiles,
      Array.from({ length: 20 }, (_, i) => ({ name: `tam/f${i}`, data: Buffer.from("x") })),
    );
    const r = refused(
      await run(many, {
        maxEntries: 10,
        maxEntryBytes: 1e6,
        maxTotalBytes: 1e6,
        maxArchiveBytes: 1e6,
      }),
    );
    expect(r.reason).toBe("bad-zip");
    expect(r.message).toMatch(/entries/);
  });
  it("bounds the download by the archive limit when the pin has no size", async () => {
    const zip = makeZip(goodFiles);
    const { size: _s, ...rest } = pinFor(zip) as Extract<SamplePin, { status: "pinned" }>;
    const dest = tmp();
    const r = await installSample({
      pin: rest as SamplePin,
      destDir: dest,
      fetch: stub(zip).fetch,
      limits: { maxEntries: 100, maxEntryBytes: 1e6, maxTotalBytes: 1e6, maxArchiveBytes: 10 },
    });
    if (r.kind !== "refused") throw new Error(JSON.stringify(r));
    expect(r.reason).toBe("download");
    const ok = await installSample({
      pin: rest as SamplePin,
      destDir: tmp(),
      fetch: stub(zip).fetch,
    });
    expect(ok.kind).toBe("installed");
  });
});

describe("FieldWorks guard resolves symlinks", () => {
  it("refuses a destination that is, or sits under, a symlink into the projects folder", async () => {
    const zip = makeZip(goodFiles);
    const fw = tmp();
    const holder = tmp();
    const link = join(holder, "link");
    symlinkSync(fw, link, "dir");
    const net = stub(zip);
    for (const dest of [link, join(link, "not", "yet")]) {
      const r = await installSample({
        pin: pinFor(zip),
        destDir: dest,
        fetch: net.fetch,
        fieldWorksFolders: [fw],
      });
      if (r.kind !== "refused") throw new Error(JSON.stringify(r));
      expect(r.reason).toBe("inside-fieldworks");
    }
    expect(net.urls).toEqual([]);
    expect(readdirSync(fw)).toEqual([]);
  });
});

describe("readSamplePin", () => {
  it("reads the shipped pin file", () => {
    const dir = tmp();
    writeFileSync(
      join(dir, "vern-sample.pin.json"),
      readFileSync(join(here, "../../../vern-sample.pin.json")),
    );
    expect(readSamplePin(dir).kind).toBe("ok");
  });
  it("returns an error, not a throw, for a missing or malformed pin file", () => {
    const missing = readSamplePin(tmp());
    expect(missing.kind).toBe("error");
    const dir = tmp();
    writeFileSync(join(dir, "vern-sample.pin.json"), "{not json");
    const bad = readSamplePin(dir);
    expect(bad.kind === "error" && bad.message).toMatch(/vern-sample\.pin\.json/);
    writeFileSync(join(dir, "vern-sample.pin.json"), JSON.stringify({ schema: 1 }));
    expect(readSamplePin(dir).kind).toBe("error");
  });
});

describe("walkthrough", () => {
  it("shows the download step only when a sample is pinned", () => {
    const pkg = JSON.parse(readFileSync(join(here, "../package.json"), "utf8"));
    const steps = pkg.contributes.walkthroughs[0].steps as { id: string; when?: string }[];
    expect(steps.find((s) => s.id === "vern.sampleGrammar")?.when).toBe("vern.samplePinned");
  });
});

// The real release asset, served from a local HTTP server (never GitHub). The repository is private, so CI cannot
// fetch it: set VERN_SAMPLE_ZIP to a local copy of tam-v0.1.0.zip (`gh release download tam-v0.1.0 -R
// johnml1135/pangloss-public-grammars`) to run it; without it the test is skipped.
const REAL_ZIP = process.env.VERN_SAMPLE_ZIP;
describe.skipIf(!REAL_ZIP)("the real tam sample release", () => {
  it("is the pinned asset: hash, size, <lang>/ layout, provenance, within SAMPLE_ZIP_LIMITS", async () => {
    const pin = parseSamplePin(readFileSync(join(here, "../../../vern-sample.pin.json"), "utf8"));
    if (pin.status !== "pinned") throw new Error("the pin is not pinned");
    const zip = readFileSync(REAL_ZIP as string);
    expect(sha(zip)).toBe(pin.sha256);
    expect(zip.length).toBe(pin.size);
    const server = createServer((req, res) => {
      if (req.url === `/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`) {
        res.writeHead(200, { "content-length": zip.length });
        res.end(zip);
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as AddressInfo;
    try {
      const dest = tmp();
      const r = await installSample({
        pin,
        destDir: dest,
        fetch: ((u: RequestInfo | URL) =>
          fetch(
            String(u).replace("https://github.com", `http://127.0.0.1:${port}`),
          )) as typeof fetch,
      });
      if (r.kind !== "installed") throw new Error(JSON.stringify(r));
      expect(r.dir).toBe(join(dest, pin.tag, "tam"));
      expect(r.licence.length).toBeGreaterThan(0);
      expect(r.sources.length).toBeGreaterThan(0);
      expect(readdirSync(join(dest, pin.tag))).toEqual(["tam"]);
      expect(readdirSync(r.dir)).toEqual(
        expect.arrayContaining(["LICENSE", "SOURCES.yaml", "project"]),
      );
    } finally {
      server.close();
    }
  });
});

describe("installedSampleProjects (#296)", () => {
  it("finds <root>/<tag>/<lang>/project in every root, and skips a root that is gone", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { installedSampleProjects } = await import("./sample-grammar.ts");
    const a = mkdtempSync(join(tmpdir(), "vern-roots-"));
    const b = mkdtempSync(join(tmpdir(), "vern-roots-"));
    mkdirSync(join(a, "tam-v0.1.0", "tam", "project"), { recursive: true });
    mkdirSync(join(b, "swh-v0.2.0", "swh", "project"), { recursive: true });
    expect(await installedSampleProjects([a, b, join(a, "gone"), a])).toEqual([
      join(a, "tam-v0.1.0", "tam", "project"),
      join(b, "swh-v0.2.0", "swh", "project"),
    ]);
  });

  it("lists only the newest tag of a language, so a pin bump leaves one row", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { installedSampleProjects } = await import("./sample-grammar.ts");
    const a = mkdtempSync(join(tmpdir(), "vern-roots-"));
    mkdirSync(join(a, "tam-v0.9.0", "tam", "project"), { recursive: true });
    mkdirSync(join(a, "tam-v0.10.0", "tam", "project"), { recursive: true });
    mkdirSync(join(a, "swh-v0.1.0", "swh", "project"), { recursive: true });
    expect((await installedSampleProjects([a])).sort()).toEqual([
      join(a, "swh-v0.1.0", "swh", "project"),
      join(a, "tam-v0.10.0", "tam", "project"),
    ]);
  });

  it("ignores a folder whose name is not <lang>-v<semver>", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { installedSampleProjects } = await import("./sample-grammar.ts");
    const a = mkdtempSync(join(tmpdir(), "vern-roots-"));
    mkdirSync(join(a, "backup", "tam", "project"), { recursive: true });
    mkdirSync(join(a, "tam-vnext", "tam", "project"), { recursive: true });
    mkdirSync(join(a, "tam-v0.1.0", "tam", "project"), { recursive: true });
    expect(await installedSampleProjects([a])).toEqual([join(a, "tam-v0.1.0", "tam", "project")]);
  });
});
