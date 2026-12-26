import {
  DOCUMENT_STATS_MAX_ID_BYTES,
  FakeEngine,
  type FakeEngineData,
  type PanGlossEngine,
} from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { DocumentStatsSync, documentIdForUri } from "./document-stats-sync.ts";

async function makeEngine(opts?: Partial<FakeEngineData>) {
  const engine = new FakeEngine({
    analyses: {},
    known: [],
    suggestions: { tga: ["taga", "ga"] },
    ...opts,
  });
  await engine.loadProject("p");
  return engine;
}

describe("documentIdForUri", () => {
  it("returns URIs <= 256 UTF-8 bytes verbatim", () => {
    const uri = "file:///home/user/notes/chapter-1.md";
    expect(documentIdForUri(uri)).toBe(uri);
    const exact = "a".repeat(DOCUMENT_STATS_MAX_ID_BYTES);
    expect(documentIdForUri(exact)).toBe(exact);
  });

  it("hashes URIs > 256 UTF-8 bytes deterministically within 256 bytes", () => {
    const longAscii = `file:///tmp/${"segment/".repeat(45)}file.md`;
    const id1 = documentIdForUri(longAscii);
    const id2 = documentIdForUri(longAscii);
    expect(id1).toBe(id2);
    expect(Buffer.byteLength(id1, "utf8")).toBeLessThanOrEqual(DOCUMENT_STATS_MAX_ID_BYTES);
    expect(id1).toMatch(/:[0-9a-f]{64}$/);
    expect(id1).not.toBe(documentIdForUri(`${longAscii}.bak`));

    const longUtf8 = `file:///tmp/${"é".repeat(160)}.md`;
    const utf8Id = documentIdForUri(longUtf8);
    expect(Buffer.byteLength(utf8Id, "utf8")).toBeLessThanOrEqual(DOCUMENT_STATS_MAX_ID_BYTES);
    expect(utf8Id).toMatch(/:[0-9a-f]{64}$/);
  });
});

describe("DocumentStatsSync", () => {
  it("syncs lazily with maxChecks: 0, dedupes same version, and resyncs on version bump", async () => {
    const engine = await makeEngine();
    const sync = new DocumentStatsSync();
    let reads = 0;
    const getText = () => {
      reads++;
      return "taga taga";
    };

    const id1 = await sync.ensureSynced(engine, "file:///a.md", 1, getText);
    expect(id1).toBe("file:///a.md");
    expect(engine.documentStatsCalls).toEqual([
      { documentId: "file:///a.md", replace: "taga taga", maxChecks: 0 },
    ]);
    expect(reads).toBe(1);

    const id2 = await sync.ensureSynced(engine, "file:///a.md", 1, getText);
    expect(id2).toBe("file:///a.md");
    expect(engine.documentStatsCalls).toHaveLength(1);
    expect(reads).toBe(1);

    const id3 = await sync.ensureSynced(engine, "file:///a.md", 2, () => "taga taga taga");
    expect(id3).toBe("file:///a.md");
    expect(engine.documentStatsCalls).toHaveLength(2);
    expect(engine.documentStatsCalls[1]).toEqual({
      documentId: "file:///a.md",
      replace: "taga taga taga",
      maxChecks: 0,
    });
  });

  it("skips oversize documents and closes a previously synced doc if it grows over the cap", async () => {
    const engine = await makeEngine();
    const sync = new DocumentStatsSync({ maxBytes: 16 });

    expect(
      await sync.ensureSynced(engine, "file:///big.md", 1, () => "a".repeat(20)),
    ).toBeUndefined();
    expect(engine.documentStatsCalls).toEqual([]);

    expect(await sync.ensureSynced(engine, "file:///grow.md", 1, () => "small")).toBe(
      "file:///grow.md",
    );
    expect(
      await sync.ensureSynced(engine, "file:///grow.md", 2, () => "a".repeat(20)),
    ).toBeUndefined();
    await Promise.resolve();
    expect(engine.documentStatsCalls.at(-1)).toEqual({
      documentId: "file:///grow.md",
      close: true,
    });
  });

  it("evicts least-recently-used documents with close: true when maxOpenDocs is reached", async () => {
    const engine = await makeEngine({ documentStatsLimits: { maxBytes: 1024, maxDocs: 8 } });
    const sync = new DocumentStatsSync({ maxOpenDocs: 2 });

    await sync.ensureSynced(engine, "file:///1.md", 1, () => "one");
    await sync.ensureSynced(engine, "file:///2.md", 1, () => "two");
    // Touch 1.md so 2.md becomes the LRU victim.
    await sync.ensureSynced(engine, "file:///1.md", 1, () => "one");
    await sync.ensureSynced(engine, "file:///3.md", 1, () => "three");
    await Promise.resolve();

    expect(engine.documentStatsCalls.some((c) => c.documentId === "file:///2.md" && c.close)).toBe(
      true,
    );
    // 1.md is still cached at version 1 (no extra replace call).
    const before = engine.documentStatsCalls.length;
    await sync.ensureSynced(engine, "file:///1.md", 1, () => "one");
    expect(engine.documentStatsCalls).toHaveLength(before);
  });

  it("adapts to smaller server-reported limits.maxDocs", async () => {
    const engine = await makeEngine({ documentStatsLimits: { maxBytes: 1024, maxDocs: 2 } });
    const sync = new DocumentStatsSync({ maxOpenDocs: 8 });

    await sync.ensureSynced(engine, "file:///1.md", 1, () => "one");
    await sync.ensureSynced(engine, "file:///2.md", 1, () => "two");
    await sync.ensureSynced(engine, "file:///3.md", 1, () => "three");
    await Promise.resolve();

    expect(engine.documentStatsCalls.some((c) => c.documentId === "file:///1.md" && c.close)).toBe(
      true,
    );
  });

  it("closes tracked docs on closeDocument and dispose across engines", async () => {
    const e1 = await makeEngine();
    const e2 = await makeEngine();
    const sync = new DocumentStatsSync();

    await sync.ensureSynced(e1, "file:///shared.md", 1, () => "alpha");
    await sync.ensureSynced(e2, "file:///shared.md", 1, () => "alpha");
    await sync.ensureSynced(e1, "file:///other.md", 1, () => "beta");

    sync.closeDocument("file:///shared.md");
    await Promise.resolve();
    expect(e1.documentStatsCalls.at(-1)).toEqual({
      documentId: "file:///shared.md",
      close: true,
    });
    expect(e2.documentStatsCalls.at(-1)).toEqual({
      documentId: "file:///shared.md",
      close: true,
    });

    sync.dispose();
    await Promise.resolve();
    expect(e1.documentStatsCalls.at(-1)).toEqual({
      documentId: "file:///other.md",
      close: true,
    });
  });

  it("starts fresh when given a new engine instance after respawn", async () => {
    const e1 = await makeEngine();
    const e2 = await makeEngine();
    const sync = new DocumentStatsSync();

    await sync.ensureSynced(e1, "file:///a.md", 3, () => "taga");
    await sync.ensureSynced(e2, "file:///a.md", 3, () => "taga");
    expect(e1.documentStatsCalls).toHaveLength(1);
    expect(e2.documentStatsCalls).toHaveLength(1);
  });

  it("closes an in-flight replace if the document closes before the reply arrives", async () => {
    const calls: unknown[] = [];
    let resolveReplace: ((v: unknown) => void) | undefined;
    const engine = {
      state: { kind: "ready", project: "p", loadMs: 0, capabilities: ["documentStats"] },
      documentStats: (req: { close?: true }) => {
        calls.push(req);
        if (req.close) {
          return Promise.resolve({
            ok: true as const,
            value: {
              documentId: "file:///race.md",
              open: false,
              openDocs: 0,
              usedBytes: 0,
              limits: { maxBytes: 1024, maxDocs: 8 },
            },
          });
        }
        return new Promise((resolve) => {
          resolveReplace = resolve;
        });
      },
    } as unknown as PanGlossEngine;

    const sync = new DocumentStatsSync();
    const pending = sync.ensureSynced(engine, "file:///race.md", 1, () => "taga");
    sync.closeDocument("file:///race.md");
    resolveReplace?.({
      ok: true,
      value: {
        documentId: "file:///race.md",
        open: true,
        openDocs: 1,
        usedBytes: 4,
        limits: { maxBytes: 1024, maxDocs: 8 },
      },
    });
    expect(await pending).toBeUndefined();
    await Promise.resolve();
    expect(calls.at(-1)).toEqual({ documentId: "file:///race.md", close: true });
  });

  it("degrades quietly when documentStats is unsupported, fails, or throws", async () => {
    const unsupported = await makeEngine({ noDocumentStats: true });
    const sync = new DocumentStatsSync();
    expect(await sync.ensureSynced(unsupported, "file:///a.md", 1, () => "taga")).toBeUndefined();
    expect(unsupported.documentStatsCalls).toEqual([]);

    const failing = await makeEngine({ documentStatsLimits: { maxBytes: 2, maxDocs: 1 } });
    expect(await sync.ensureSynced(failing, "file:///a.md", 1, () => "longer")).toBeUndefined();

    const throwing = {
      state: { kind: "ready", project: "p", loadMs: 0, capabilities: ["documentStats"] },
      documentStats: vi.fn().mockRejectedValue(new Error("boom")),
    } as unknown as PanGlossEngine;
    expect(await sync.ensureSynced(throwing, "file:///a.md", 1, () => "taga")).toBeUndefined();
  });
});
