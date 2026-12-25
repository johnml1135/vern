import { stringSource } from "@vern/extract";
import type { WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it, vi } from "vitest";
import { OpenDocuments } from "../open-documents.ts";
import { register } from "./fwmd.ts";

interface FakeDoc {
  uri: { scheme: string; fsPath: string; toString(): string };
  languageId: string;
  version: number;
  lineCount: number;
  isClosed: boolean;
  text: string;
}

interface FakeDiag {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  message: string;
  severity: number;
  code?: string;
  source?: string;
}

const h = vi.hoisted(() => ({
  documents: [] as FakeDoc[],
  opened: [] as ((d: FakeDoc) => void)[],
  changed: [] as ((e: { document: FakeDoc; contentChanges: readonly unknown[] }) => void)[],
  closed: [] as ((d: FakeDoc) => void)[],
  extensionsChanged: [] as (() => void)[],
  diagnostics: new Map<string, FakeDiag[]>(),
  installed: false,
  activated: 0,
}));

vi.mock("vscode", () => {
  const on = <T>(list: T[], f: T) => {
    list.push(f);
    return { dispose() {} };
  };
  return {
    ThemeIcon: class {},
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    Range: class {
      start: { line: number; character: number };
      end: { line: number; character: number };
      constructor(sl: number, sc: number, el: number, ec: number) {
        this.start = { line: sl, character: sc };
        this.end = { line: el, character: ec };
      }
    },
    Diagnostic: class {
      range: unknown;
      message: string;
      severity: number;
      code?: string;
      source?: string;
      constructor(range: unknown, message: string, severity: number) {
        this.range = range;
        this.message = message;
        this.severity = severity;
      }
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: { toString(): string }, diags: FakeDiag[]) =>
          h.diagnostics.set(uri.toString(), diags),
        delete: (uri: { toString(): string }) => h.diagnostics.delete(uri.toString()),
        clear: () => h.diagnostics.clear(),
        dispose: () => {},
      }),
    },
    workspace: {
      get textDocuments() {
        return h.documents;
      },
      onDidOpenTextDocument: (f: (d: FakeDoc) => void) => on(h.opened, f),
      onDidChangeTextDocument: (
        f: (e: { document: FakeDoc; contentChanges: readonly unknown[] }) => void,
      ) => on(h.changed, f),
      onDidCloseTextDocument: (f: (d: FakeDoc) => void) => on(h.closed, f),
    },
    extensions: {
      getExtension: () =>
        h.installed
          ? {
              activate: async () => {
                h.activated++;
              },
            }
          : undefined,
      onDidChange: (f: () => void) => on(h.extensionsChanged, f),
    },
  };
});

function makeDoc(fsPath: string, text: string, languageId = "markdown", version = 1): FakeDoc {
  const uri = { scheme: "file", fsPath, toString: () => `file://${fsPath}` };
  return {
    uri,
    languageId,
    version,
    lineCount: text.split(/\r\n?|\n/).length,
    isClosed: false,
    text,
  };
}

function makeWs(id: string, kind: WsInfo["kind"], fontFamily: string): WsInfo {
  return { id, kind, fontFamily, rtl: false, isDefault: false, ldml: "project" };
}

function makeOpenDocs() {
  return new OpenDocuments<FakeDoc>({
    source: (doc) => stringSource(doc.text),
    log: () => {},
  });
}

function setup(
  chosen: () => boolean,
  restored: PromiseLike<unknown>,
  opts: {
    writingSystems?: () => readonly WsInfo[];
    otherWritingSystems?: () => readonly (readonly WsInfo[])[];
  } = {},
) {
  Object.assign(h, {
    documents: [],
    opened: [],
    changed: [],
    closed: [],
    extensionsChanged: [],
    activated: 0,
  });
  h.diagnostics.clear();
  h.installed = true;
  const openDocs = makeOpenDocs();
  const changed: (() => void)[] = [];
  const grammarsChanged: (() => void)[] = [];
  register({ subscriptions: [] } as never, {
    projectChosen: chosen,
    writingSystems: opts.writingSystems ?? (() => []),
    otherWritingSystems: opts.otherWritingSystems ?? (() => []),
    projectNames: () => [],
    onGrammarsChanged: (f) => {
      grammarsChanged.push(f as () => void);
      return { dispose() {} };
    },
    editors: { attach() {}, detach() {} } as never,
    openDocs: openDocs as never,
    pickers: {} as never,
    onProjectChanged: (f) => {
      changed.push(f as () => void);
      return { dispose() {} };
    },
    restored,
    log: () => {},
  });
  return {
    openDocs,
    projectChanged: () => {
      for (const f of changed) f();
    },
    grammarsChanged: () => {
      for (const f of grammarsChanged) f();
    },
  };
}

const never = new Promise<never>(() => {});
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const waitFor = <T>(fn: () => T) => vi.waitFor(fn, { timeout: 2000, interval: 10 });

describe("when vern wakes FieldWorks Markdown", () => {
  it("does so when a Markdown document opens, not another kind", async () => {
    setup(() => true, never);
    const plain = makeDoc("/a.txt", "hello", "plaintext");
    h.documents.push(plain);
    for (const f of h.opened) f(plain);
    await settle();
    expect(h.activated).toBe(0);
    const md = makeDoc("/a.md", "# hello", "markdown");
    h.documents.push(md);
    for (const f of h.opened) f(md);
    await settle();
    expect(h.activated).toBe(1);
  });

  it("does so when the last project has been restored, which fires no project change", async () => {
    let chosen = false;
    let restore = () => {};
    setup(
      () => chosen,
      new Promise<void>((r) => {
        restore = r;
      }),
    );
    h.documents.push(makeDoc("/a.md", "# hello", "markdown"));
    chosen = true;
    await settle();
    expect(h.activated).toBe(0);
    restore();
    await settle();
    expect(h.activated).toBe(1);
  });

  it("does so on a project change and on FieldWorks Markdown being installed", async () => {
    let chosen = false;
    const t = setup(() => chosen, never);
    h.documents.push(makeDoc("/a.md", "# hello", "markdown"));
    chosen = true;
    t.projectChanged();
    await settle();
    expect(h.activated).toBe(1);

    setup(() => true, never);
    h.installed = false;
    const md = makeDoc("/a.md", "# hello", "markdown");
    h.documents.push(md);
    for (const f of h.opened) f(md);
    await settle();
    h.installed = true;
    for (const f of h.extensionsChanged) f();
    await settle();
    expect(h.activated).toBe(1);
  });
});

describe("writing-system near-miss diagnostics (#568)", () => {
  it("reports near misses on open FWMD files and clears on close or project removal", async () => {
    let chosen = true;
    let ws: WsInfo[] = [makeWs("ta", "vern", "Noto Sans Tamil")];
    const t = setup(() => chosen, Promise.resolve(), {
      writingSystems: () => ws,
    });
    const doc = makeDoc("/note.fw.md", "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n");
    h.documents.push(doc);
    t.openDocs.open(doc);
    for (const f of h.opened) f(doc);
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toHaveLength(1);
    });
    const diags = h.diagnostics.get(doc.uri.toString());
    expect(diags?.[0]?.code).toBe("vern.fwmd.ws.near-miss");
    expect(diags?.[0]?.source).toBe("Vern");
    expect(diags?.[0]?.severity).toBe(1);
    expect(diags?.[0]?.message).toContain("ta-Arab");
    expect(diags?.[0]?.message).toContain("ta");
    expect(diags?.[0]?.range).toEqual({
      start: { line: 4, character: 11 },
      end: { line: 4, character: 18 },
    });

    // Clearing the project removes diagnostics immediately.
    chosen = false;
    t.projectChanged();
    expect(h.diagnostics.size).toBe(0);

    // Restoring project with a matching writing system keeps diagnostics clear.
    chosen = true;
    ws = [makeWs("ta-Arab", "vern", "Noto Nastaliq Urdu")];
    t.projectChanged();
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toEqual([]);
    });

    // Switching back to near-miss writing system warns again, then closing clears it.
    ws = [makeWs("ta", "vern", "Noto Sans Tamil")];
    t.projectChanged();
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toHaveLength(1);
    });

    doc.isClosed = true;
    for (const f of h.closed) f(doc);
    expect(h.diagnostics.has(doc.uri.toString())).toBe(false);
  });

  it("ignores plain markdown files without fwmd: 1 and updates when fwmd: 1 is added", async () => {
    const t = setup(() => true, Promise.resolve(), {
      writingSystems: () => [makeWs("ta", "vern", "Noto Sans Tamil")],
    });
    const doc = makeDoc("/plain.md", "[foo]{lang=ta-Arab}\n");
    h.documents.push(doc);
    t.openDocs.open(doc);
    for (const f of h.opened) f(doc);
    await waitFor(() => {
      expect(h.diagnostics.has(doc.uri.toString())).toBe(false);
    });
    // Give the background scan a turn so a false positive cannot slip past early.
    await settle(60);
    expect(h.diagnostics.has(doc.uri.toString())).toBe(false);

    doc.text = "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n";
    doc.lineCount = 6;
    doc.version = 2;
    t.openDocs.change(doc, []);
    for (const f of h.changed) f({ document: doc, contentChanges: [{}] });
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toHaveLength(1);
    });
  });

  it("re-evaluates open FWMD files when extra grammar projects change", async () => {
    let others: WsInfo[][] = [];
    const t = setup(() => true, Promise.resolve(), {
      writingSystems: () => [makeWs("en", "analysis", "Charis")],
      otherWritingSystems: () => others,
    });
    const doc = makeDoc("/multi.fw.md", "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n");
    h.documents.push(doc);
    t.openDocs.open(doc);
    for (const f of h.opened) f(doc);
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toEqual([]);
    });

    others = [[makeWs("ta", "vern", "Noto Sans Tamil")]];
    t.grammarsChanged();
    await waitFor(() => {
      expect(h.diagnostics.get(doc.uri.toString())).toHaveLength(1);
    });
  });

  it("does not create a frozen OpenDocuments record for an untracked or untitled document", async () => {
    const t = setup(() => true, Promise.resolve(), {
      writingSystems: () => [makeWs("ta", "vern", "Noto Sans Tamil")],
    });
    const untracked = makeDoc("/excluded.fw.md", "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n");
    h.documents.push(untracked);
    for (const f of h.opened) f(untracked);

    const untitled = {
      uri: { scheme: "untitled", fsPath: "Untitled-1", toString: () => "untitled:Untitled-1" },
      languageId: "markdown",
      version: 1,
      lineCount: 5,
      isClosed: false,
      text: "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n",
    };
    h.documents.push(untitled);
    t.openDocs.open(untitled);
    for (const f of h.opened) f(untitled);

    await settle(60);
    expect(t.openDocs.of(untracked)).toBeUndefined();
    expect(h.diagnostics.has(untracked.uri.toString())).toBe(false);
    expect(h.diagnostics.has(untitled.uri.toString())).toBe(false);
  });
});
