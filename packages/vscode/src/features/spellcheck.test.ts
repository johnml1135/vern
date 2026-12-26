import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckVerdict,
  FakeEngine,
  type PanGlossEngine,
  type SegmentRequest,
  type SuggestOutcome,
} from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageHost } from "../language-host.ts";
import { OpenDocuments } from "../open-documents.ts";
import { textSourceOf } from "../open-documents-adapter.ts";
import type { AcceptedShare } from "../spell-controller.ts";

// A stand-in for the vscode module: just what features/spellcheck.ts touches.
const h = vi.hoisted(() => {
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const on = (name: string) => (fn: (e: unknown) => void) => {
    listeners[name] = [...(listeners[name] ?? []), fn];
    return { dispose: () => {} };
  };
  const state = {
    config: { enabled: true, debounceMs: 500 } as Record<string, unknown>,
    docs: [] as unknown[],
    diagnostics: new Map<string, unknown[]>(),
    provider: undefined as undefined | { provideCodeActions(...a: unknown[]): Promise<unknown[]> },
    commands: new Map<string, (...a: never[]) => unknown>(),
    root: undefined as string | undefined,
    active: undefined as unknown,
    noEngine: false,
    hasProject: true,
    maxSet: 0,
    messages: [] as string[],
    nextMessagePick: undefined as string | undefined,
    warnings: [] as { message: string; buttons: string[] }[],
    editors: [] as {
      document: { uri: { toString(): string } };
      visibleRanges: unknown[];
      selections?: unknown[];
      setDecorations(t: unknown, r: unknown[]): void;
    }[],
    painted: [] as unknown[][],
  };
  return { listeners, on, state };
});

vi.mock("vscode", () => {
  class Position {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }
  class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(start: Position, end: Position) {
      this.start = start;
      this.end = end;
    }
  }
  class Selection {
    readonly start: Position;
    readonly end: Position;
    readonly active: Position;
    readonly isEmpty: boolean;
    constructor(start: Position, end: Position) {
      this.start = start;
      this.end = end;
      this.active = end;
      this.isEmpty = start.line === end.line && start.character === end.character;
    }
  }
  return {
    Position,
    Range,
    Selection,
    Uri: {
      parse: (s: string) => ({
        toString: () => s,
        fsPath: s.replace(/^file:\/\//, ""),
        scheme: "file",
      }),
      file: (p: string) => ({ toString: () => `file://${p}`, fsPath: p, scheme: "file" }),
    },
    ThemeColor: class {
      id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    Disposable: {
      from: (...ds: { dispose(): void }[]) => ({
        dispose: () => ds.forEach((d) => void d.dispose()),
      }),
    },
    TextDocumentSaveReason: { Manual: 1, AfterDelay: 2, FocusOut: 3 },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    Diagnostic: class {
      source?: string;
      code?: string;
      range: unknown;
      message: string;
      severity: number;
      constructor(range: unknown, message: string, severity: number) {
        this.range = range;
        this.message = message;
        this.severity = severity;
      }
    },
    CodeAction: class {
      title: string;
      kind: string;
      diagnostics?: unknown[];
      edit?: { edits: [unknown, string][] };
      command?: { command: string; arguments?: unknown[] };
      constructor(title: string, kind: string) {
        this.title = title;
        this.kind = kind;
      }
    },
    EventEmitter: class {
      #listeners: ((e?: unknown) => void)[] = [];
      event = (l: (e?: unknown) => void) => {
        this.#listeners.push(l);
        return { dispose: () => {} };
      };
      fire(e?: unknown) {
        for (const l of this.#listeners) l(e);
      }
      dispose() {}
    },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    CodeActionKind: { QuickFix: "quickfix", SourceFixAll: "source.fixAll" },
    WorkspaceEdit: class {
      edits: [unknown, string][] = [];
      replace(_u: unknown, _r: unknown, text: string) {
        this.edits.push([_r, text]);
      }
    },
    commands: {
      registerCommand: (name: string, fn: (...a: never[]) => unknown) => {
        h.state.commands.set(name, fn);
        return { dispose: () => {} };
      },
      executeCommand: async () => undefined,
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: { toString(): string }, d: unknown[]) => {
          h.state.maxSet = Math.max(h.state.maxSet, d.length);
          h.state.diagnostics.set(uri.toString(), d);
        },
        delete: (uri: { toString(): string }) => h.state.diagnostics.delete(uri.toString()),
        dispose: () => {},
      }),
      registerCodeActionsProvider: (_s: unknown, p: never) => {
        h.state.provider = p;
        return { dispose: () => {} };
      },
    },
    window: {
      get activeTextEditor() {
        return h.state.active;
      },
      showInformationMessage: (m: string) => {
        h.state.messages.push(m);
        const pick = h.state.nextMessagePick;
        h.state.nextMessagePick = undefined;
        return Promise.resolve(pick);
      },
      showErrorMessage: async (m: string) => void h.state.messages.push(m),
      showWarningMessage: (m: string, ...buttons: string[]) => {
        h.state.warnings.push({ message: m, buttons });
        return Promise.resolve(undefined);
      },
      get visibleTextEditors() {
        return h.state.editors;
      },
      createTextEditorDecorationType: () => ({ dispose: () => {} }),
      onDidChangeTextEditorVisibleRanges: h.on("visible"),
      onDidChangeVisibleTextEditors: h.on("shown"),
      onDidChangeTextEditorSelection: h.on("selection"),
    },
    workspace: {
      getConfiguration: () => ({ get: (k: string) => h.state.config[k] }),
      getWorkspaceFolder: () => (h.state.root ? { uri: { fsPath: h.state.root } } : undefined),
      get workspaceFolders() {
        return h.state.root ? [{ uri: { fsPath: h.state.root } }] : undefined;
      },
      asRelativePath: (p: string) => p,
      createFileSystemWatcher: (glob: string) => {
        // The list files; the `.pangloss` folder itself; and every delete, which forgets documents.
        const kind = glob === "**/*" ? "any" : glob.endsWith("/.pangloss") ? "folder" : "watch";
        return {
          onDidChange: h.on(`${kind}Change`),
          onDidCreate: h.on(`${kind}Create`),
          onDidDelete: h.on(`${kind}Delete`),
          dispose: () => {},
        };
      },
      get textDocuments() {
        return h.state.docs;
      },
      onDidOpenTextDocument: h.on("open"),
      onDidChangeTextDocument: h.on("change"),
      onDidCloseTextDocument: h.on("close"),
      onDidDeleteFiles: h.on("deleteFiles"),
      onDidRenameFiles: h.on("renameFiles"),
      onWillSaveTextDocument: h.on("willSave"),
      onDidChangeConfiguration: h.on("config"),
    },
  };
});

// In-memory WordListStore mock so list tests avoid real disk I/O under fake timers. `readRaw` is a recognizable text
// (`accepted:a,b|ignored:c`), or undefined when nothing is held (a deleted file).
const memLists = vi.hoisted(() => ({
  /** The file does not parse. */
  broken: false,
  lists: new Map<string, { accepted: Set<string>; ignored: Set<string> }>(),
  /** The `(root, lang, kind, words)` of each write, in order. */
  writes: [] as { root: string; lang: string | undefined; kind: string; words: string[] }[],
  invalidated: [] as (string | undefined)[],
  /** A thrown message for the next write (a file PanGloss would refuse). */
  refuseWrite: undefined as string | undefined,
  /** A thrown message for the next write (a disk that will not take it). */
  failWrite: undefined as string | undefined,
  /** The patcher passed by `registerSpell` into `WordListStore`. */
  patch: undefined as ((req: unknown) => Promise<unknown>) | undefined,
}));

// What `pangloss import-fieldworks-words` merged into the lists, without a binary.
const imports = vi.hoisted(() => ({
  done: [] as { lang: string; file: string; added: number; addedWords: string[] }[],
  /** What the import says it kept ignored and left out, for every file. */
  keptIgnored: 0,
  skipped: [] as { entry: string; line: number }[],
}));

vi.mock("../spell-import.ts", () => ({
  importFieldWorksWords: async () => ({
    done: imports.done.map((d) => ({
      ...d,
      total: d.added,
      keptIgnored: imports.keptIgnored,
      skipped: imports.skipped,
    })),
    failed: [],
  }),
}));

vi.mock("../spell-ignore.ts", () => ({
  wordListsFilePath: (root: string, lang?: string) =>
    `${root}/.pangloss/word-lists.${lang ?? "default"}.toml`,
  languageOfListFile: (p: string) => {
    const m = /word-lists\.(.+)\.toml$/.exec(p);
    return m && m[1] !== "default" ? m[1] : undefined;
  },
  listedWords: (l: { accepted: string[]; ignored: string[] }) =>
    new Set([...l.accepted, ...l.ignored]),
  samePath: (p: string) => p,
  changedWords: (
    before?: { accepted: string[]; ignored: string[] },
    after?: { accepted: string[]; ignored: string[] },
  ) => {
    if (!before || !after) return [];
    const place = (l: { accepted: string[]; ignored: string[] }) =>
      new Map([
        ...l.accepted.map((w) => [w, "accepted"] as const),
        ...l.ignored.map((w) => [w, "ignored"] as const),
      ]);
    const a = place(before);
    const b = place(after);
    return [
      ...new Set([
        ...[...a].filter(([w, k]) => b.get(w) !== k).map(([w]) => w),
        ...[...b].filter(([w, k]) => a.get(w) !== k).map(([w]) => w),
      ]),
    ];
  },
  WordListStore: class {
    constructor(patch?: (req: unknown) => Promise<unknown>) {
      memLists.patch = patch;
    }
    /** What `load` last gave, until the file is invalidated: a reading of the lists as held in memory. */
    cache = new Map<string, { language: string; accepted: string[]; ignored: string[] }>();
    async load(_root: string, lang?: string) {
      if (memLists.broken) throw new Error("half a line");
      const hit = this.cache.get(lang ?? "");
      if (hit) return hit;
      const l = memLists.lists.get(lang ?? "");
      const read = {
        language: lang ?? "default",
        accepted: [...(l?.accepted ?? [])],
        ignored: [...(l?.ignored ?? [])],
      };
      this.cache.set(lang ?? "", read);
      return read;
    }
    async readRaw(_root: string, lang?: string) {
      const l = memLists.lists.get(lang ?? "");
      return l
        ? `accepted:${[...l.accepted].join(",")}|ignored:${[...l.ignored].join(",")}`
        : undefined;
    }
    async listed(_root: string, lang?: string) {
      const l = await this.load(_root, lang);
      return new Set([...l.accepted, ...l.ignored]);
    }
    async addAll(root: string, lang: string | undefined, kind: string, words: string[]) {
      if (memLists.refuseWrite) {
        const message = memLists.refuseWrite;
        memLists.refuseWrite = undefined;
        const { WordListsError } = await import("@vern/engine");
        throw new WordListsError(message);
      }
      if (memLists.failWrite) {
        const message = memLists.failWrite;
        memLists.failWrite = undefined;
        throw new Error(message);
      }
      memLists.writes.push({ root, lang, kind, words: [...words] });
      const l = memLists.lists.get(lang ?? "") ?? { accepted: new Set(), ignored: new Set() };
      const [to, from] = kind === "accepted" ? [l.accepted, l.ignored] : [l.ignored, l.accepted];
      for (const w of words) {
        from.delete(w);
        to.add(w);
      }
      memLists.lists.set(lang ?? "", l);
      // Mirror WordListStore.#write: the store caches what it just read from disk and wrote.
      this.cache.set(lang ?? "", {
        language: lang ?? "default",
        accepted: [...l.accepted],
        ignored: [...l.ignored],
      });
      return { path: "", added: words.length, text: "" };
    }
    invalidate(path?: string) {
      memLists.invalidated.push(path);
      this.cache.clear();
    }
  },
}));

import * as vscode from "vscode";
import { jargonIn } from "../spell-wording.ts";
import { WordListRefusals } from "../word-list-refusals.ts";
import { Editors } from "./editors.ts";
import type { ShownDocuments } from "./shown-documents.ts";
import { CHECK_OVERSIZE_COMMAND, CHECK_WHOLE_FILE_COMMAND, register } from "./spellcheck.ts";

class MockTextDocument {
  version: number;
  isClosed = false;
  languageId: string;
  readonly uri: { scheme: string; fsPath: string; toString(): string };
  text: string;
  readonly getTextCalls: (vscode.Range | undefined)[] = [];
  private cachedText: string | undefined;
  private cachedStarts: Int32Array | undefined;

  constructor(name: string, version = 1, text = "bad ok", languageId?: string) {
    this.version = version;
    this.text = text;
    this.languageId =
      languageId ?? (name.endsWith(".md") || name.endsWith(".fw.md") ? "markdown" : "plaintext");
    this.uri = {
      scheme: "file",
      fsPath: `/${name}`,
      toString: () => `file:///${name}`,
    };
  }

  private lineStarts(): Int32Array {
    if (this.cachedStarts && this.cachedText === this.text) return this.cachedStarts;
    const starts: number[] = [0];
    for (let i = 0; i < this.text.length; i++) {
      const c = this.text.charCodeAt(i);
      if (c === 13 && this.text.charCodeAt(i + 1) === 10) i++;
      if (c === 13 || c === 10) starts.push(i + 1);
    }
    this.cachedText = this.text;
    this.cachedStarts = Int32Array.from(starts);
    return this.cachedStarts;
  }

  get lineCount(): number {
    return this.lineStarts().length;
  }

  lineAt(line: number) {
    const starts = this.lineStarts();
    const start = starts[line] ?? this.text.length;
    const next = line + 1 < starts.length ? (starts[line + 1] as number) : this.text.length;
    let end = next;
    if (end > start && this.text.charCodeAt(end - 1) === 10) end--;
    if (end > start && this.text.charCodeAt(end - 1) === 13) end--;
    return {
      text: this.text.slice(start, end),
      range: new vscode.Range(new vscode.Position(line, 0), new vscode.Position(line, end - start)),
    };
  }

  offsetAt(pos: number | { line: number; character: number }): number {
    if (typeof pos === "number") return pos;
    const starts = this.lineStarts();
    const base = starts[Math.min(Math.max(0, pos.line), starts.length - 1)] ?? 0;
    return Math.min(this.text.length, base + pos.character);
  }

  positionAt(offset: number): vscode.Position {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const starts = this.lineStarts();
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return new vscode.Position(lo, clamped - (starts[lo] as number));
  }

  getText(range?: vscode.Range): string {
    this.getTextCalls.push(range);
    if (!range) return this.text;
    return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
  }
}

const mkDoc = (name: string, version = 1, text = "bad ok", languageId?: string) =>
  new MockTextDocument(name, version, text, languageId);

const fire = (name: string, e?: unknown) => {
  for (const l of h.listeners[name] ?? []) l(e);
};

async function setup(
  verdict: (w: string) => CheckVerdict = (w) => ({
    status: w === "ok" ? "accepted" : "misspelled",
  }),
  stems?: { suggestions: string[]; choices: unknown[] },
  opts: {
    defaultLang?: string;
    stamp?: () => string | undefined;
    useOpenDocs?: boolean;
    /** Runs when the engine takes a `wordLists` request: a test changes what PanGloss answers and its stamp here. */
    onWordLists?: (request: { document: string }) => void;
    /** What the engine answers `wordLists` instead of success. */
    wordListsError?: { code: string; message: string; reason?: string };
    listRefusals?: WordListRefusals;
    /** No engine is up: `loadedEngines` is empty. */
    noLoadedEngines?: boolean;
    /** The document the running engine last took. */
    accepted?: () => string | undefined;
    /** More running engines of the same language, each holding the document given here. */
    others?: (string | undefined)[];
    /** One more engine that is still loading; this answers its `wordLists`. */
    loading?: (request: { document: string }) => Promise<unknown>;
    /** A check of these words is not answered before this resolves: a run that lasts. */
    hold?: { word: string; until: Promise<void> };
    /** When true, advertise `documentStats` on `ready` and record calls + `suggest.documentId`. */
    documentStats?: boolean | "fail" | "unknownOnce";
  } = {},
) {
  const engineChanged: (() => void)[] = [];
  const langChanged: (() => void)[] = [];
  const asks = { check: 0 };
  const wordLists: { document: string }[] = [];
  const documentStatsCalls: unknown[] = [];
  const suggestDocumentIds: (string | undefined)[] = [];
  const logs: string[] = [];
  const stateListeners = new Set<(s: unknown) => void>();
  const fakeSeg = new FakeEngine({ analyses: {}, known: [] });
  await fakeSeg.loadProject("/p");

  let returnedUnknownOnce = false;
  const engine = {
    get state() {
      const s = opts.stamp?.();
      const caps = ["check", "wordLists", ...(opts.documentStats ? ["documentStats"] : [])];
      return s !== undefined || opts.documentStats
        ? {
            kind: "ready" as const,
            project: "/p",
            loadMs: 0,
            capabilities: caps,
            ...(s !== undefined ? { inputsStamp: s } : {}),
          }
        : { kind: "idle" as const };
    },
    onStateChange: (fn: (s: unknown) => void) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    wordLists: async (request: { document: string }) => {
      wordLists.push(request);
      if (opts.wordListsError) return { ok: false as const, error: opts.wordListsError };
      opts.onWordLists?.(request);
      for (const fn of stateListeners) fn(engine.state);
      return {
        ok: true as const,
        value: {
          language: "en",
          sourceSha256: "f".repeat(64),
          accepted: 0,
          ignored: 0,
          changed: true,
        },
      };
    },
    acceptedWordList: () => opts.accepted?.(),
    segment: (req: SegmentRequest) => fakeSeg.segment(req),
    check: async (w: string[]) => {
      asks.check++;
      return { ok: true as const, value: w.map(verdict) };
    },
    checkStamped: async (w: string[]) => {
      asks.check++;
      if (opts.hold && w.includes(opts.hold.word)) await opts.hold.until;
      const s = opts.stamp?.();
      return {
        ok: true as const,
        value: { verdicts: w.map(verdict), ...(s !== undefined ? { inputsStamp: s } : {}) },
      };
    },
    documentStats: opts.documentStats
      ? async (req: { documentId: string; close?: true }) => {
          documentStatsCalls.push(req);
          if (opts.documentStats === "fail" && !req.close) {
            return {
              ok: false as const,
              error: { code: "request_too_large", message: "too big" },
            };
          }
          return {
            ok: true as const,
            value: {
              documentId: req.documentId,
              open: !req.close,
              openDocs: req.close ? 0 : 1,
              usedBytes: req.close ? 0 : 10,
              limits: { maxBytes: 8_388_608, maxDocs: 8 },
            },
          };
        }
      : undefined,
    suggest: async (_word: string, sOpts?: { documentId?: string }) => {
      suggestDocumentIds.push(sOpts?.documentId);
      if (opts.documentStats === "unknownOnce" && sOpts?.documentId && !returnedUnknownOnce) {
        returnedUnknownOnce = true;
        return {
          ok: false as const,
          error: {
            code: "bad_request",
            reason: "document_unknown",
            message: `suggest: unknown document "${sOpts.documentId}"`,
          },
        };
      }
      return stems
        ? {
            ok: true as const,
            value: {
              status: "suggestions",
              complete: true,
              suggestions: stems.suggestions.map((word) => ({ word, kind: "edit", edits: 1 })),
            } satisfies SuggestOutcome,
          }
        : { ok: false as const, error: { code: "unsupported_op", message: "" } };
    },
    stems: async (w: string[]) =>
      stems
        ? {
            ok: true as const,
            value: {
              results: w.map((word) => ({ word, choices: stems.choices })),
              complete: true,
            },
          }
        : { ok: false as const, error: { code: "unsupported_op", message: "" } },
    inventory: async () => ({
      ok: false as const,
      error: { code: "unsupported_op", message: "" },
    }),
  } as unknown as PanGlossEngine;

  const openDocs = new OpenDocuments<vscode.TextDocument>({ log: () => {}, source: textSourceOf });
  void opts.useOpenDocs;

  const languages: LanguageHost = {
    sourcesResolver: async () => () => ({ default: opts.defaultLang ?? "en" }),
    invalidate: () => {},
    resolve: async () => undefined,
    vernacularFor: async () => ({ appearance: {}, fonts: {} }),
  };

  const memento = new Map<string, unknown>();
  const ctx = {
    extensionPath: "/nonexistent",
    subscriptions: [] as { dispose(): void }[],
    workspaceState: {
      get: (k: string) => memento.get(k),
      update: (k: string, v: unknown) => void memento.set(k, v),
    },
  };
  const shares: { document: unknown; share: AcceptedShare | undefined }[] = [];
  const textEditors = (doc: { uri: { toString(): string } }) =>
    h.state.editors.filter((e) => e.document.uri.toString() === doc.uri.toString());
  const editors = new Editors();
  const deps = {
    shown: {
      textEditors,
      views: (doc: { uri: { toString(): string } }) => [
        ...textEditors(doc),
        ...editors
          .live()
          .filter(
            (e) => e.visibleRanges.length > 0 && e.document.uri.toString() === doc.uri.toString(),
          ),
      ],
      editors,
    } as unknown as Pick<ShownDocuments, "textEditors" | "views" | "editors">,
    analysis: () => ({ isVernDocument: () => true }) as never,
    languages,
    routing: async () => ({
      catalog: [{ project: "/p", vernacular: [opts.defaultLang ?? "en"] }],
      defaultProject: "/p",
    }),
    openDocs,
    onLanguagesChange: (fn: () => void) => {
      langChanged.push(fn);
      return { dispose: () => {} };
    },
    quietEngine: async () => (h.state.noEngine ? undefined : engine),
    hasProject: () => h.state.hasProject,
    onEngineChange: (fn: () => void) => {
      engineChanged.push(fn);
      return { dispose: () => {} };
    },
    log: (line: string) => void logs.push(line),
    defaultVernacular: () => opts.defaultLang ?? "en",
    vernacularLanguages: () => [opts.defaultLang ?? "en"],
    panglossBinary: async () => "/bin/pangloss",
    ...(opts.listRefusals ? { listRefusals: opts.listRefusals } : {}),
    loadedEngines: () => [
      ...(opts.noLoadedEngines
        ? []
        : [
            { project: "/p", engine, vernacular: [opts.defaultLang ?? "en"] },
            ...(opts.others ?? []).map((held, i) => ({
              project: `/p${i}`,
              engine: { ...engine, acceptedWordList: () => held } as PanGlossEngine,
              vernacular: [opts.defaultLang ?? "en"],
            })),
          ]),
      ...(opts.loading
        ? [
            {
              project: "/loading",
              engine: {
                state: { kind: "loading" },
                wordLists: opts.loading,
                acceptedWordList: () => undefined,
              } as unknown as PanGlossEngine,
              vernacular: [opts.defaultLang ?? "en"],
            },
          ]
        : []),
    ],
    ...(stems
      ? {
          addedStems: {
            workspaceFolder: () => "/ws",
            nameOf: () => "g",
            indexOf: () => undefined,
            sourceOf: () => undefined,
            engineFor: async () => ({ ok: true as const, value: engine }),
          },
        }
      : {}),
  };
  const feature = register(ctx as never, deps);
  feature.onAccepted((e) => shares.push(e));
  ctx.subscriptions.push(feature.watchLists());
  return {
    feature,
    engineChanged,
    langChanged,
    asks,
    shares,
    openDocs,
    wordLists,
    documentStatsCalls,
    suggestDocumentIds,
    logs,
    editors,
    dispose: () => {
      for (const s of ctx.subscriptions) s.dispose();
    },
  };
}

describe("features/spellcheck lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    memLists.broken = false;
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.provider = undefined;
    h.state.commands.clear();
    h.state.root = undefined;
    h.state.active = undefined;
    h.state.editors = [];
    h.state.noEngine = false;
    h.state.hasProject = true;
    h.state.messages = [];
    h.state.nextMessagePick = undefined;
    memLists.lists.clear();
    memLists.writes.length = 0;
    memLists.invalidated.length = 0;
    memLists.refuseWrite = undefined;
  });
  afterEach(() => vi.useRealTimers());

  it("shows diagnostics for a document after the debounce with zero bare doc.getText() calls and removes them on close", async () => {
    await setup();
    const d = mkDoc("a.txt");
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
    expect(d.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
    fire("close", d);
    expect(h.state.diagnostics.has("file:///a.txt")).toBe(false);
  });

  it("checks the file in the active editor before a file in the background (#583)", async () => {
    const asked: string[] = [];
    await setup((w) => {
      asked.push(w);
      return { status: "misspelled" };
    });
    const behind = mkDoc("behind.txt", 1, "behind");
    const front = mkDoc("front.txt", 1, "front");
    h.state.active = { document: front, visibleRanges: [], selections: [] };
    for (const d of [behind, front]) fire("open", d);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toEqual(["front", "behind"]);
  });

  /** A file in the active editor whose check does not end, and a second file. */
  async function longActiveRun() {
    await setup(undefined, undefined, {
      hold: { word: "front", until: new Promise<void>(() => {}) },
    });
    const editorOf = (document: MockTextDocument) => ({
      document,
      visibleRanges: [],
      selections: [],
      setDecorations: () => {},
    });
    const front = editorOf(mkDoc("front.txt", 1, "front"));
    const second = editorOf(mkDoc("second.txt", 1, "second"));
    h.state.active = front;
    const marked = () => h.state.diagnostics.get("file:///second.txt")?.length ?? 0;
    return { front, second, marked };
  }

  it("does not make a file visible in another split wait for the active file (#583)", async () => {
    const { front, second, marked } = await longActiveRun();
    h.state.editors = [front, second];
    for (const e of [front, second]) fire("open", e.document);
    await vi.advanceTimersByTimeAsync(1000);
    expect(marked()).toBe(1);
  });

  it("lets a waiting file go as soon as it is the one in the active editor (#675)", async () => {
    const { front, second, marked } = await longActiveRun();
    h.state.editors = [front];
    for (const e of [front, second]) fire("open", e.document);
    await vi.advanceTimersByTimeAsync(1000);
    expect(marked()).toBe(0);
    // No event of the document's own: only which editor is active changes.
    h.state.active = second;
    await vi.advanceTimersByTimeAsync(100);
    expect(marked()).toBe(1);
  });

  it("checks the part with the caret first in the active editor (#583)", async () => {
    const asked: string[] = [];
    await setup((w) => {
      asked.push(w);
      return { status: "misspelled" };
    });
    const d = mkDoc("long.txt", 1, "one\n\ntwo");
    const editor = {
      document: d,
      visibleRanges: [],
      selections: [new vscode.Selection(new vscode.Position(2, 0), new vscode.Position(2, 0))],
      setDecorations: () => {},
    };
    h.state.active = editor;
    h.state.editors = [editor];
    fire("open", d);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toEqual(["two", "one"]);
  });

  it("removes diagnostics of a deleted file, a renamed-away file and a deleted folder, and drops a late result", async () => {
    const t = await setup();
    const a = mkDoc("a.txt");
    const b = mkDoc("dir/b.txt");
    const c = mkDoc("c.txt");
    for (const d of [a, b, c]) fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.size).toBe(3);
    fire("deleteFiles", { files: [a.uri] });
    fire("renameFiles", { files: [{ oldUri: c.uri }] });
    fire("anyDelete", { toString: () => "file:///dir" });
    expect(h.state.diagnostics.size).toBe(0);
    a.text = "xbad ok";
    a.version = 2;
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "x" }],
    });
    fire("anyDelete", a.uri);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
    expect(t.feature.findings(a.uri as never)).toEqual([]);
  });

  it("a deleted document still listed by VS Code gets nothing back on a refresh", async () => {
    await setup();
    const a = mkDoc("a.txt");
    h.state.docs = [a];
    fire("open", a);
    await vi.advanceTimersByTimeAsync(600);
    fire("deleteFiles", { files: [a.uri] });
    expect(h.state.diagnostics.size).toBe(0);
    h.state.config["severity.notRecognized"] = "error";
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell.severity" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
    const b = mkDoc("b.txt");
    b.isClosed = true;
    h.state.docs = [b];
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
  });

  it("a renamed folder clears the open documents under its old uri", async () => {
    await setup();
    const b = mkDoc("dir/b.txt");
    fire("open", b);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.size).toBe(1);
    fire("renameFiles", { files: [{ oldUri: { toString: () => "file:///dir" } }] });
    expect(h.state.diagnostics.size).toBe(0);
  });

  it("clears diagnostics when the feature is turned off, and restores them when turned on", async () => {
    await setup();
    const d = mkDoc("a.txt");
    h.state.docs = [d];
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    h.state.config.enabled = false;
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell.enabled" });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.has("file:///a.txt")).toBe(false);
    h.state.config.enabled = true;
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell.enabled" });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
  });

  it("rechecks open documents when the project or engine changes, and clears everything on close-project (#494)", async () => {
    const { engineChanged, feature } = await setup();
    const d = mkDoc("a.txt");
    h.state.docs = [d];
    expect(h.state.diagnostics.size).toBe(0);
    for (const fn of engineChanged) fn();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);

    h.state.hasProject = false;
    for (const fn of engineChanged) fn();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.size).toBe(0);
    expect(feature.findings(d.uri as never)).toEqual([]);
  });

  it("emits complete: true and clears diagnostics for an empty document", async () => {
    const t = await setup();
    const d = mkDoc("empty.txt", 1, "");
    h.state.docs = [d];
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.has("file:///empty.txt")).toBe(false);
    expect(t.shares.at(-1)?.share).toEqual({ counts: [], unknown: 0, complete: true });
  });
});

describe("features/spellcheck severity, ignore, hold-back, degradation, and fix-all", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.root = undefined;
    h.state.active = undefined;
    h.state.editors = [];
    h.state.hasProject = true;
    h.state.messages = [];
    h.state.nextMessagePick = undefined;
    memLists.lists.clear();
    memLists.writes.length = 0;
    memLists.invalidated.length = 0;
    memLists.refuseWrite = undefined;
    h.state.warnings.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  const shown = async (d: MockTextDocument) => {
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    return (h.state.diagnostics.get(d.uri.toString()) ?? []) as {
      severity: number;
      code: string;
      message: string;
    }[];
  };

  it("shows Information by default and follows vern.spell.severity.<category>", async () => {
    await setup();
    expect((await shown(mkDoc("a.txt")))[0]).toMatchObject({ severity: 2, code: "notRecognized" });
    await setup();
    h.state.config["severity.notRecognized"] = "error";
    expect((await shown(mkDoc("b.txt")))[0]).toMatchObject({ severity: 0 });
    h.state.config["severity.notRecognized"] = "off";
    expect(await shown(mkDoc("c.txt"))).toEqual([]);
  });

  it("outlines the letters PanGloss names inside a word, in UTF-16 ranges, and clears them with the word", async () => {
    const word = "k\u{1d41a}\u0436x";
    const text = `ok ${word}`;
    await setup((w) =>
      w === "ok"
        ? { status: "accepted" }
        : {
            status: "incomplete",
            limits: ["invalid_shape"],
            foreignLetters: [{ at: 2, letter: "\u0436", script: "Cyrl" }],
          },
    );
    const d = mkDoc("marks.txt", 1, text);
    h.state.editors = [
      {
        document: d,
        visibleRanges: [
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, text.length)),
        ],
        setDecorations: (_t, r) => void h.state.painted.push(r),
      },
    ];
    const diags = await shown(d);
    expect(diags).toHaveLength(1);
    expect(diags[0]?.message).toContain("\u0436 (Cyrillic)");
    const last = h.state.painted.at(-1) as {
      start: { character: number };
      end: { character: number };
    }[];
    expect(last.map((r) => [r.start.character, r.end.character])).toEqual([[6, 7]]);
    expect(text.slice(6, 7)).toBe("\u0436");
  });

  it("sends vern.marks box decorations to FWMD 0.8.0 Rich editors, hides while typing, redraws on caret exit, and clears on close", async () => {
    const text = "ok ab\u0436d";
    const { editors, dispose } = await setup((w) =>
      w === "ok"
        ? { status: "accepted" }
        : {
            status: "incomplete",
            limits: ["invalid_shape"],
            foreignLetters: [{ at: 2, letter: "\u0436", script: "Cyrl" }],
          },
    );
    const d = mkDoc("rich-marks.fw.md", 1, text, "markdown");
    const liveCalls: {
      uri: string;
      owner: string;
      ranges: { style: string; color?: string; range: vscode.Range }[];
    }[] = [];
    const emit = () => ({ event: () => ({ dispose() {} }), fire: () => {} });
    const selEvent = h.on("liveSel");
    const liveEditor = {
      document: d,
      documentVersion: 1,
      selection: new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0)),
      visibleRanges: [
        new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, text.length)),
      ],
      viewColumn: 1,
    };
    const api = {
      apiVersion: 1,
      visibleLiveEditors: [liveEditor],
      getActiveLiveEditor: () => liveEditor,
      revealRange: async () => true,
      onDidChangeVisibleLiveEditors: emit().event,
      onDidChangeActiveLiveEditor: emit().event,
      onDidChangeLiveEditorSelection: selEvent,
      onDidChangeLiveEditorVisibleRanges: emit().event,
      setDecorations: (
        uri: vscode.Uri | string,
        owner: string,
        ranges: { style: string; color?: string; range: vscode.Range }[],
      ) => {
        liveCalls.push({ uri: typeof uri === "string" ? uri : uri.toString(), owner, ranges });
      },
    };
    editors.attach(api);

    await shown(d);
    const painted = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(painted?.uri).toBe(d.uri.toString());
    expect(
      painted?.ranges.map((r) => [
        r.range.start.character,
        r.range.end.character,
        r.style,
        r.color,
      ]),
    ).toEqual([[5, 6, "box", "editorWarning.foreground"]]);

    // Typing inside the word hides the box (hold-back), and moving caret away redraws it.
    liveCalls.length = 0;
    d.version = 2;
    d.text = "ok ab\u0436dx";
    fire("change", {
      document: d,
      contentChanges: [
        {
          range: new vscode.Range(new vscode.Position(0, 7), new vscode.Position(0, 7)),
          rangeOffset: 7,
          rangeLength: 0,
          text: "x",
        },
      ],
    });
    liveEditor.documentVersion = 2;
    liveEditor.selection = new vscode.Selection(
      new vscode.Position(0, 8),
      new vscode.Position(0, 8),
    );
    fire("liveSel", liveEditor);
    const hidden = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(hidden?.ranges).toEqual([]);

    liveCalls.length = 0;
    liveEditor.selection = new vscode.Selection(
      new vscode.Position(0, 0),
      new vscode.Position(0, 0),
    );
    fire("liveSel", liveEditor);
    const redrawn = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(
      redrawn?.ranges.map((r) => [r.range.start.character, r.range.end.character, r.style]),
    ).toEqual([[5, 6, "box"]]);

    // Closing the document clears vern.marks.
    liveCalls.length = 0;
    d.isClosed = true;
    fire("close", d);
    const cleared = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(cleared?.uri).toBe(d.uri.toString());
    expect(cleared?.ranges).toEqual([]);

    // Re-mark and delete via renameFiles clears vern.marks.
    const d2 = mkDoc("deleted-marks.fw.md", 1, text, "markdown");
    liveEditor.document = d2;
    liveEditor.documentVersion = 1;
    await shown(d2);
    liveCalls.length = 0;
    fire("renameFiles", { files: [{ oldUri: d2.uri }] });
    const clearedOnDelete = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(clearedOnDelete?.uri).toBe(d2.uri.toString());
    expect(clearedOnDelete?.ranges).toEqual([]);

    // Re-mark and dispose (reload/deactivate) clears vern.marks via Uri.parse.
    const d3 = mkDoc("dispose-marks.fw.md", 1, text, "markdown");
    liveEditor.document = d3;
    liveEditor.documentVersion = 1;
    await shown(d3);
    expect(liveCalls.filter((c) => c.owner === "vern.marks").at(-1)?.ranges).toHaveLength(1);
    liveCalls.length = 0;
    dispose();
    const clearedOnDispose = liveCalls.filter((c) => c.owner === "vern.marks").at(-1);
    expect(clearedOnDispose?.uri).toBe(d3.uri.toString());
    expect(clearedOnDispose?.ranges).toEqual([]);
  });

  it.each([
    ["Markdown", "ok k&#1078;x"],
    ["USFM", "ok k\\nd \u0436\\nd*x"],
  ])(
    "draws no outline where %s markup inside the word moves the raw text off PanGloss's letter",
    async (_n, text) => {
      await setup(() => ({
        status: "incomplete",
        limits: ["invalid_shape"],
        foreignLetters: [{ at: 1, letter: "\u0436", script: "Cyrl" }],
      }));
      const d = mkDoc("markup.txt", 1, text);
      h.state.editors = [
        {
          document: d,
          visibleRanges: [
            new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, text.length)),
          ],
          setDecorations: (_t, r) => void h.state.painted.push(r),
        },
      ];
      h.state.painted.length = 0;
      await shown(d);
      expect(h.state.painted.flat()).toEqual([]);
    },
  );

  it("offers This word is fine in a workspace and fix-all for wrong-script words", async () => {
    const fix = {
      word: "kitabu",
      changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
    };
    const text = "kit\u0430bu kit\u0430bu";
    await setup(() => ({ status: "wrong-script", fix }));
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, text);
    const diags = (await shown(d)) as never[];
    expect(diags).toHaveLength(2);
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as {
      title: string;
      kind: string;
      command?: { command: string; arguments: unknown[] };
      edit?: { edits: [unknown, string][] };
    }[];
    const titles = acts.map((a) => a.title);
    expect(titles.flatMap(jargonIn)).toEqual([]);
    expect(titles[0]).toContain('Change to "kitabu"');
    expect(titles.some((t) => t.startsWith('This word is fine: stop marking "kit\u0430bu"'))).toBe(
      true,
    );
    const fine = acts.find((a) => a.command);
    expect(fine?.command?.command).toBe("vern.spell.addWord");
    expect(fine?.command?.arguments?.[2]).toBe("kit\u0430bu");
    const all = acts.find((a) => a.kind === "source.fixAll");
    expect(all?.title).toBe("Fix all wrong-script letters");
    expect(all?.edit?.edits.map((e) => e[1])).toEqual(["kitabu", "kitabu"]);
  });

  it("offers This word is fine for a word with a link inside it (#472)", async () => {
    await setup((w) => ({ status: w === "palabra" ? "misspelled" : "accepted" }));
    h.state.root = "/ws";
    const d = mkDoc("a.md", 1, "pa[lab](u)ra", "markdown");
    const diags = (await shown(d)) as never[];
    expect(diags).toHaveLength(1);
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as {
      title: string;
      command?: { command: string; arguments: unknown[] };
      edit?: unknown;
      disabled?: { reason: string };
    }[];
    const fine = acts.find((a) => a.command?.command === "vern.spell.addWord");
    expect(fine?.command?.arguments?.[2]).toBe("palabra");
    expect(acts.some((a) => a.edit)).toBe(false);
    expect(acts.find((a) => a.disabled)?.title).toContain("change this word by hand");
  });

  // #685: the Rich Text Editor saves a letter next to bold as a numeric reference.
  describe("a word with a letter saved as a code (#685)", () => {
    const text = "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2960;\u0b95\u0bcd";
    const word = "\u0b90\u0b95\u0bcd";
    type Act = {
      title: string;
      kind: string;
      disabled?: unknown;
      edit?: { edits: [vscode.Range, string][] };
    };
    const actionsOf = async (d: MockTextDocument, diags: { range: vscode.Range }[]) => {
      const at = diags.filter((x) => d.getText(x.range).startsWith("&#"));
      expect(at).toHaveLength(1);
      return (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: at, only: undefined },
        { onCancellationRequested: () => {} },
      )) as Act[];
    };
    const applied = (d: MockTextDocument, [range, to]: [vscode.Range, string]) =>
      d.text.slice(0, d.offsetAt(range.start)) + to + d.text.slice(d.offsetAt(range.end));
    const open = async (verdict: CheckVerdict, suggestions?: string[]) => {
      await setup(
        (w) => (w === word ? verdict : { status: "accepted" }),
        suggestions ? { suggestions, choices: [] } : undefined,
      );
      const d = mkDoc("a.md", 1, text, "markdown");
      const diags = (await shown(d)) as unknown as { range: vscode.Range }[];
      return { d, diags };
    };

    it("offers a suggestion that keeps a code where the bold needs one", async () => {
      const { d, diags } = await open({ status: "misspelled" }, ["\u0b92\u0b95\u0bcd"]);
      const acts = await actionsOf(d, diags);
      expect(acts.some((a) => a.disabled)).toBe(false);
      const fix = acts.find((a) => a.edit);
      expect(applied(d, fix?.edit?.edits[0] as [vscode.Range, string])).toBe(
        "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2962;\u0b95\u0bcd",
      );
    });

    it("is changed by the look-alike quick fix and by Fix all", async () => {
      const { d, diags } = await open({
        status: "wrong-script",
        fix: {
          word: "\u0b92\u0b95\u0bcd",
          changes: [{ at: 0, from: "\u0b90", to: "\u0b92", fromScript: "Taml", toScript: "Taml" }],
        },
      });
      const acts = await actionsOf(d, diags);
      const want = "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2962;\u0b95\u0bcd";
      const quick = acts.find((a) => a.kind === "quickfix" && a.edit);
      expect(applied(d, quick?.edit?.edits[0] as [vscode.Range, string])).toBe(want);
      const all = acts.find((a) => a.kind === "source.fixAll");
      expect(all?.edit?.edits).toHaveLength(1);
      expect(applied(d, all?.edit?.edits[0] as [vscode.Range, string])).toBe(want);
    });

    it("offers no fix, and says so, when a suggestion has no place beside the bold (#686)", async () => {
      const joined = "\u0b85\u0bb5\u0ba9\u0bcd-\u0b90\u0b95\u0bcd";
      await setup((w) => ({ status: w === joined ? "misspelled" : "accepted" }), {
        suggestions: ["x"],
        choices: [],
      });
      const d = mkDoc("h.md", 1, text.replace(".**", "-**"), "markdown");
      const diags = (await shown(d)) as never[];
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as Act[];
      expect(acts.some((a) => a.edit)).toBe(false);
      expect(acts.find((a) => a.disabled)?.title).toBe(
        "Fix to... (not offered here: change this word by hand)",
      );
    });

    it("adds a disabled note when some suggestions apply beside bold and others are dropped (#693)", async () => {
      const joined = "\u0b85\u0bb5\u0ba9\u0bcd-\u0b90\u0b95\u0bcd";
      const keepable = "\u0b85\u0bb5\u0ba9\u0bcd-\u0b92\u0b95\u0bcd";
      await setup((w) => ({ status: w === joined ? "misspelled" : "accepted" }), {
        suggestions: [keepable, "x"],
        choices: [],
      });
      const d = mkDoc("h2.md", 1, text.replace(".**", "-**"), "markdown");
      const diags = (await shown(d)) as unknown as { range: vscode.Range }[];
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as (Act & { disabled?: { reason: string } })[];
      const fixes = acts.filter((a) => a.edit);
      expect(fixes).toHaveLength(1);
      expect(applied(d, fixes[0]?.edit?.edits[0] as [vscode.Range, string])).toBe(
        "**\u0b85\u0bb5\u0ba9\u0bcd-**&#2962;\u0b95\u0bcd",
      );
      const note = acts.find((a) => a.disabled);
      expect(note?.title).toBe("Other suggestions are not offered here (change this word by hand)");
      expect(note?.disabled?.reason).toContain("markup or coded letter");
      expect(jargonIn(note?.title ?? "")).toEqual([]);
    });

    it("fixes a hyphenated word whose bold ends inside it (#686)", async () => {
      const joined = "un-hapy";
      await setup((w) => ({ status: w === joined ? "misspelled" : "accepted" }), {
        suggestions: ["un-happy"],
        choices: [],
      });
      const d = mkDoc("p.md", 1, "**un-**&#104;apy", "markdown");
      const diags = (await shown(d)) as never[];
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as Act[];
      expect(acts.some((a) => a.disabled)).toBe(false);
      const fix = acts.find((a) => a.edit);
      expect(applied(d, fix?.edit?.edits[0] as [vscode.Range, string])).toBe("**un-**&#104;appy");
    });

    it("changes a Tamil word with bold inside it by the quick fix and by Fix all (#686)", async () => {
      const joined = "\u0b85\u0bb5\u0ba9\u0bcd-\u0b90\u0b95\u0bcd";
      const fixedTo = "\u0b85\u0bb5\u0ba9\u0bcd-\u0b92\u0b95\u0bcd";
      await setup((w) =>
        w === joined
          ? {
              status: "wrong-script",
              fix: {
                word: fixedTo,
                changes: [
                  { at: 6, from: "\u0b90", to: "\u0b92", fromScript: "Taml", toScript: "Taml" },
                ],
              },
            }
          : { status: "accepted" },
      );
      const d = mkDoc("t.md", 1, text.replace(".**", "-**"), "markdown");
      const diags = (await shown(d)) as never[];
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as Act[];
      const want = "**\u0b85\u0bb5\u0ba9\u0bcd-**&#2962;\u0b95\u0bcd";
      for (const kind of ["quickfix", "source.fixAll"]) {
        const act = acts.find((a) => a.kind === kind && a.edit);
        expect(applied(d, act?.edit?.edits[0] as [vscode.Range, string])).toBe(want);
      }
    });

    it("draws the letter box on the letter inside a word with markup", async () => {
      await setup((w) =>
        w === "abcd"
          ? {
              status: "incomplete",
              limits: ["invalid_shape"],
              foreignLetters: [{ at: 2, letter: "c", script: "Cyrl" }],
            }
          : { status: "accepted" },
      );
      const bold = "a**b**cd";
      const d = mkDoc("m.md", 1, bold, "markdown");
      h.state.editors = [
        {
          document: d,
          visibleRanges: [
            new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, bold.length)),
          ],
          setDecorations: (_t, r) => void h.state.painted.push(r),
        },
      ];
      await shown(d);
      const last = h.state.painted.at(-1) as vscode.Range[];
      expect(last.map((r) => [r.start.character, r.end.character])).toEqual([[6, 7]]);
    });

    it("draws the letter box on the letter after the code", async () => {
      await setup((w) =>
        w === word
          ? {
              status: "incomplete",
              limits: ["invalid_shape"],
              foreignLetters: [{ at: 1, letter: "\u0b95", script: "Cyrl" }],
            }
          : { status: "accepted" },
      );
      const d = mkDoc("box.md", 1, text, "markdown");
      h.state.editors = [
        {
          document: d,
          visibleRanges: [
            new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, text.length)),
          ],
          setDecorations: (_t, r) => void h.state.painted.push(r),
        },
      ];
      await shown(d);
      const at = text.indexOf("&#2960;") + "&#2960;".length;
      const last = h.state.painted.at(-1) as vscode.Range[];
      expect(last.map((r) => [r.start.character, r.end.character])).toEqual([[at, at + 1]]);
    });
  });

  it("orders the menu: Fix to (5), This word is fine, Add stem (3), Other, Edit added words", async () => {
    const noun = {
      id: `sig_${"a".repeat(64)}`,
      pos: { id: "n", label: "noun" },
      features: [],
      mpr: [],
      canonicalEncoding: "n",
      entryCount: 1,
    };
    const choices = ["s1", "s2", "s3", "s4"].map((stem) => ({
      stem,
      classes: [noun],
      parse: { morphs: [] },
    }));
    await setup(undefined, { suggestions: ["a", "b", "c", "d", "e", "f"], choices });
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, "bad");
    const diags = (await shown(d)) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: diags, only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string; command?: { command: string } }[];
    expect(acts.map((a) => a.title).flatMap(jargonIn)).toEqual([]);
    const kinds = acts.map((a) =>
      a.title.startsWith("Change to")
        ? "fix"
        : a.title.includes("as a new word")
          ? "stem"
          : a.title.includes("with details")
            ? "other"
            : a.title.startsWith("This word is fine")
              ? "fine"
              : a.title.startsWith("Edit the words added")
                ? "edit"
                : a.title.startsWith("Show the grammar's reading")
                  ? "analysis"
                  : a.title,
    );
    expect(kinds).toEqual([
      ...Array(5).fill("fix"),
      "fine",
      ...Array(3).fill("stem"),
      "other",
      "edit",
      "analysis",
    ]);
    expect(acts.at(-1)?.command).toEqual({
      command: "vern.showAnalysis",
      title: "Show analysis",
      arguments: [{ word: "bad", project: "/p" }],
    });
  });

  it("offers This word is fine without a workspace folder, and says what to do when it is chosen (#229)", async () => {
    await setup();
    const d = mkDoc("a.txt", 1, "bad");
    const diags = (await shown(d)) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: diags, only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string; command?: { command: string; arguments: unknown[] } }[];
    const fine = acts.find((a) => a.command?.command === "vern.spell.addWord");
    expect(fine?.title).toBe('This word is fine: stop marking "bad" (needs a folder open)');
    h.state.warnings.length = 0;
    await (h.state.commands.get("vern.spell.addWord") as (...a: unknown[]) => Promise<void>)(
      d.uri,
      undefined,
      "bad",
    );
    expect(h.state.warnings).toEqual([
      {
        message: expect.stringContaining("Open the folder that holds it (File > Open Folder)"),
        buttons: ["Open Folder"],
      },
    ]);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
  });

  describe("word lists go to PanGloss, which applies them (#448)", () => {
    const cmd = (name: string) => h.state.commands.get(name) as (...a: unknown[]) => Promise<void>;
    const listFile = (u: string) => ({ fsPath: u, toString: () => u });
    const asked = (verdict: CheckVerdict, listed: Set<string>) => (w: string) =>
      listed.has(w) ? ({ status: "ignored", source: "wordlist" } as CheckVerdict) : verdict;
    const bad = (w: string): CheckVerdict => ({ status: w === "ok" ? "accepted" : "misspelled" });

    it("Ignore word writes the ignored list, sends it to the engine that is up, and the new inputsStamp rechecks: the squiggle stays until the new answers arrive", async () => {
      let stamp = "1".repeat(64);
      const listed = new Set<string>();
      const t = await setup((w) => asked(bad(w), listed)(w), undefined, {
        stamp: () => stamp,
        onWordLists: () => {
          listed.add("bad");
          stamp = "2".repeat(64);
        },
      });
      const toldWords: string[] = [];
      t.feature.onIgnoreChanged((w) => toldWords.push(w));
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      h.state.docs = [d];
      expect(await shown(d)).toHaveLength(1);
      expect(t.asks.check).toBe(1);

      // A span with no declared language is in the project's default vernacular language: `en`, never `default`.
      await cmd("vern.spell.ignoreWord")(d.uri, undefined, "bad");
      expect(memLists.writes).toEqual([
        { root: "/ws", lang: "en", kind: "ignored", words: ["bad"] },
      ]);
      expect(t.wordLists).toEqual([{ document: "accepted:|ignored:bad" }]);
      expect(toldWords).toEqual(["bad"]);
      // Nothing is drawn away by Vern: PanGloss's answer does it.
      expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(t.asks.check).toBe(2);
      expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
    });

    it("This word is fine writes the accepted list, and a word on the ignored list moves over", async () => {
      const t = await setup();
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      h.state.docs = [d];
      await cmd("vern.spell.ignoreWord")(d.uri, "en", "bad");
      await cmd("vern.spell.addWord")(d.uri, "en", "bad");
      expect(memLists.writes.map((w) => [w.lang, w.kind])).toEqual([
        ["en", "ignored"],
        ["en", "accepted"],
      ]);
      expect(t.wordLists.map((r) => r.document)).toEqual([
        "accepted:|ignored:bad",
        "accepted:bad|ignored:",
      ]);
    });

    it("sends nothing and starts nothing when no engine is up; the file is still written", async () => {
      const t = await setup(undefined, undefined, { noLoadedEngines: true });
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.ignoreWord")(d.uri, "en", "bad");
      expect(memLists.writes).toHaveLength(1);
      expect(t.wordLists).toEqual([]);
    });

    it("sends to an engine only for a language its project holds", async () => {
      const t = await setup(undefined, undefined, { defaultLang: "sw" });
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.ignoreWord")(d.uri, "xx", "bad");
      expect(memLists.writes).toHaveLength(1);
      expect(t.wordLists).toEqual([]);
      await cmd("vern.spell.ignoreWord")(d.uri, "SW", "bad");
      expect(t.wordLists).toHaveLength(1);
    });

    it("logs PanGloss's refusal (a language it does not hold) and goes on", async () => {
      const t = await setup(undefined, undefined, {
        wordListsError: { code: "bad_request", message: "no source holds en", reason: "language" },
      });
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.ignoreWord")(d.uri, "en", "bad");
      expect(
        t.logs.some(
          (l) => l.includes("did not take the en word lists") && l.includes("(language)"),
        ),
      ).toBe(true);
    });

    it("does not say This word is fine worked when PanGloss refuses the list, and shows its reason", async () => {
      const shownWarnings: string[] = [];
      const t = await setup(undefined, undefined, {
        wordListsError: { code: "bad_request", message: "no source holds en", reason: "language" },
        listRefusals: new WordListRefusals((m) => shownWarnings.push(m)),
      });
      const toldWords: string[] = [];
      t.feature.onIgnoreChanged((w) => toldWords.push(w));
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.addWord")(d.uri, "en", "bad");
      await cmd("vern.spell.addWord")(d.uri, "en", "bad");
      expect(toldWords).toEqual([]);
      expect(shownWarnings).toEqual(
        Array(2).fill(
          "Vern: PanGloss did not take .pangloss/word-lists.en.toml, so words in it may be marked until it is corrected: no source holds en",
        ),
      );
      expect(await t.feature.ignoredWords("/ws", "en")).toEqual(new Set());
    });

    it("keeps the words of the document the running engine took, whatever the file holds now", async () => {
      let accepted: string | undefined =
        'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = ["kept"]\nignored = []\n';
      const t = await setup(undefined, undefined, { accepted: () => accepted });
      h.state.root = "/ws";
      memLists.lists.set("en", { accepted: new Set(["typed"]), ignored: new Set() });
      expect(await t.feature.ignoredWords("/ws", "en")).toEqual(new Set(["kept"]));
      // Another folder's lists are not what PanGloss holds.
      expect(await t.feature.ignoredWords("/other", "en")).toEqual(new Set(["typed"]));
      accepted = undefined;
      expect(await t.feature.ignoredWords("/ws", "en")).toEqual(new Set(["typed"]));
    });

    const listDoc = (...ignored: string[]) =>
      `format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = []\nignored = [${ignored.map((w) => `"${w}"`).join(", ")}]\n`;
    const listPath = "/ws/.pangloss/word-lists.en.toml";
    const changeList = async (words: string[]) => {
      memLists.lists.set("en", { accepted: new Set(), ignored: new Set(words) });
      fire("watchChange", listFile(listPath));
      await vi.advanceTimersByTimeAsync(10);
    };

    it("clears the mark when the file is fixed while no engine is up (#598)", async () => {
      const refusals = new WordListRefusals(() => {});
      const opts: Parameters<typeof setup>[2] = {
        wordListsError: { code: "bad_request", message: "half an entry" },
        listRefusals: refusals,
      };
      await setup(undefined, undefined, opts);
      h.state.root = "/ws";
      await changeList(["a"]);
      expect(refusals.list()).toHaveLength(1);
      opts.noLoadedEngines = true;
      // The same text again is still the text that was refused.
      await changeList(["a"]);
      expect(refusals.list()).toHaveLength(1);
      await changeList(["a", "b"]);
      expect(refusals.list()).toEqual([]);
    });

    it("ignores a word only when every running engine's list has it (#598)", async () => {
      const t = await setup(undefined, undefined, {
        accepted: () => listDoc("both", "one"),
        others: [listDoc("both")],
      });
      h.state.root = "/ws";
      expect(await t.feature.ignoredWords("/ws", "en")).toEqual(new Set(["both"]));
    });

    it("tells the Words view of a word a fixed list drops after a broken one (#598)", async () => {
      let held = listDoc("gone");
      const opts: Parameters<typeof setup>[2] = {
        accepted: () => held,
        onWordLists: (r) => {
          held = r.document.includes("gone") ? listDoc("gone") : listDoc();
        },
      };
      const t = await setup(undefined, undefined, opts);
      h.state.root = "/ws";
      const told: string[] = [];
      t.feature.onIgnoreChanged((w) => told.push(w));
      opts.wordListsError = { code: "bad_request", message: "half an entry" };
      memLists.broken = true;
      await changeList(["gone"]);
      delete opts.wordListsError;
      memLists.broken = false;
      told.length = 0;
      await changeList([]);
      expect(told).toContain("gone");
    });

    describe("a grammar that is still loading (#598)", () => {
      const never = () => new Promise<never>(() => {});
      const refusal = {
        ok: false as const,
        error: { code: "bad_request", message: "half an entry" },
      };
      /** `This word is fine` on "bad", with what was said about it. */
      const addWord = async (opts: Parameters<typeof setup>[2]) => {
        const warnings: string[] = [];
        const refusals = new WordListRefusals((m) => warnings.push(m));
        const t = await setup(undefined, undefined, { listRefusals: refusals, ...opts });
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        h.state.root = "/ws";
        let done = false;
        void cmd("vern.spell.addWord")(mkDoc("a.txt", 1, "bad").uri, "en", "bad").then(() => {
          done = true;
        });
        await vi.advanceTimersByTimeAsync(10);
        return { ...t, told, warnings, refusals, done: () => done };
      };
      /** An engine that answers when the test says. */
      const later = () => {
        const answers: ((v: unknown) => void)[] = [];
        const fails: ((e: Error) => void)[] = [];
        const loading = () =>
          new Promise<unknown>((ok, no) => {
            answers.push(ok);
            fails.push(no);
          });
        return { loading, answers, fails };
      };

      it("is not waited for: the word is told at once, also beside a ready grammar", async () => {
        const t = await addWord({ loading: never });
        expect(t.done()).toBe(true);
        expect(t.told).toEqual(["bad"]);
        expect(t.wordLists).toHaveLength(1);
      });

      it("does not hold up an import that a ready grammar took", async () => {
        await setup(undefined, undefined, { loading: never });
        h.state.root = "/ws";
        h.state.config.fieldWorksWordLists = "/dics";
        imports.done = [{ lang: "en", file: "en.dic", added: 1, addedWords: ["a"] }];
        h.state.messages.length = 0;
        void cmd("vern.spell.importFieldWorksWords")();
        await vi.advanceTimersByTimeAsync(10);
        delete h.state.config.fieldWorksWordLists;
        expect(h.state.messages.join(" ")).toContain("imported 1 new word from en.dic");
      });

      it("alone, leaves the words not yet in use at once", async () => {
        await setup(undefined, undefined, { noLoadedEngines: true, loading: never });
        h.state.root = "/ws";
        h.state.config.fieldWorksWordLists = "/dics";
        imports.done = [{ lang: "en", file: "en.dic", added: 1, addedWords: ["a"] }];
        h.state.messages.length = 0;
        void cmd("vern.spell.importFieldWorksWords")();
        await vi.advanceTimersByTimeAsync(10);
        delete h.state.config.fieldWorksWordLists;
        expect(h.state.messages.join(" ")).toContain("has not taken them into use yet");
      });

      it("marks a refusal it answers later, tells it once and reads the words again", async () => {
        const l = later();
        const t = await addWord({ noLoadedEngines: true, loading: l.loading });
        expect(t.done()).toBe(true);
        expect(t.refusals.list()).toEqual([]);
        t.told.length = 0;
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        for (const answer of l.answers) answer(refusal);
        await vi.advanceTimersByTimeAsync(10);
        expect(t.refusals.list()).toHaveLength(1);
        expect(t.warnings).toHaveLength(1);
        expect(t.told).toContain("bad");
      });

      it("keeps the newer answer when an older one arrives after it", async () => {
        const l = later();
        const t = await addWord({ noLoadedEngines: true, loading: l.loading });
        await cmd("vern.spell.ignoreWord")(mkDoc("a.txt", 1, "bad").uri, "en", "other");
        l.answers[1]?.({ ok: true, value: {} });
        l.answers[0]?.(refusal);
        await vi.advanceTimersByTimeAsync(10);
        expect(t.refusals.list()).toEqual([]);
        expect(t.warnings).toEqual([]);
      });

      it("only logs a load that fails", async () => {
        const l = later();
        const t = await addWord({ noLoadedEngines: true, loading: l.loading });
        for (const fail of l.fails) fail(new Error("the load failed"));
        await vi.advanceTimersByTimeAsync(10);
        expect(t.logs.join(" ")).toContain("the load failed");
        expect(t.refusals.list()).toEqual([]);
        expect(t.warnings).toEqual([]);
      });
    });

    it("warns once for one save, naming both ready grammars that refused it (#606)", async () => {
      const shownWarnings: string[] = [];
      await setup(undefined, undefined, {
        others: [undefined],
        wordListsError: { code: "bad_request", message: "half an entry" },
        listRefusals: new WordListRefusals((m) => shownWarnings.push(m), {
          grammar: (_path, project) => project.slice(1),
        }),
      });
      h.state.root = "/ws";
      fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
      await vi.advanceTimersByTimeAsync(10);
      expect(shownWarnings).toHaveLength(1);
      expect(shownWarnings[0]).toContain("for p and p0, so");
    });

    it("warns once while autosave sends new refused texts, and again after a save by the person", async () => {
      const shownWarnings: string[] = [];
      const t = await setup(undefined, undefined, {
        wordListsError: { code: "bad_request", message: "half an entry" },
        listRefusals: new WordListRefusals((m) => shownWarnings.push(m)),
      });
      h.state.root = "/ws";
      const file = "/ws/.pangloss/word-lists.en.toml";
      const save = async (word: string, reason: vscode.TextDocumentSaveReason) => {
        memLists.lists.set("en", { accepted: new Set([word]), ignored: new Set() });
        fire("willSave", { document: { uri: listFile(file) }, reason });
        fire("watchChange", listFile(file));
        await vi.advanceTimersByTimeAsync(10);
      };
      await save("a", vscode.TextDocumentSaveReason.AfterDelay);
      await save("ab", vscode.TextDocumentSaveReason.AfterDelay);
      await save("abc", vscode.TextDocumentSaveReason.FocusOut);
      expect(t.wordLists).toHaveLength(3);
      expect(shownWarnings).toHaveLength(1);
      await save("abcd", vscode.TextDocumentSaveReason.Manual);
      expect(shownWarnings).toHaveLength(2);
      await save("abcde", vscode.TextDocumentSaveReason.AfterDelay);
      expect(shownWarnings).toHaveLength(2);
      // Deleted with no list to send: it is not refused any more, so a new refused file is news.
      memLists.lists.clear();
      fire("watchDelete", listFile(file));
      await vi.advanceTimersByTimeAsync(10);
      await save("z", vscode.TextDocumentSaveReason.AfterDelay);
      expect(shownWarnings).toHaveLength(3);
    });

    describe("importing FieldWorks' added words", () => {
      const run = async (
        opts: Parameters<typeof setup>[2],
        found: { added?: number; keptIgnored?: number; skipped?: typeof imports.skipped } = {},
      ) => {
        const t = await setup(undefined, undefined, opts);
        h.state.root = "/ws";
        h.state.config.fieldWorksWordLists = "/dics";
        const added = found.added ?? 2;
        const addedWords = ["a", "b"].slice(0, added);
        imports.done = [{ lang: "en", file: "en.dic", added, addedWords }];
        imports.keptIgnored = found.keptIgnored ?? 0;
        imports.skipped = found.skipped ?? [];
        h.state.messages.length = 0;
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        await cmd("vern.spell.importFieldWorksWords")();
        delete h.state.config.fieldWorksWordLists;
        return { ...t, told };
      };

      it("says imported when PanGloss took the list", async () => {
        const t = await run({});
        expect(h.state.messages.join(" ")).toContain("imported 2 new words from en.dic");
        expect(t.told).toEqual(["a", "b"]);
      });

      it("says why PanGloss did not take it, and claims no import", async () => {
        const shownWarnings: string[] = [];
        const t = await run({
          wordListsError: { code: "bad_request", message: "no source holds en" },
          listRefusals: new WordListRefusals((m) => shownWarnings.push(m)),
        });
        expect(shownWarnings).toEqual([expect.stringContaining("no source holds en")]);
        expect(h.state.messages).toEqual([]);
        expect(t.told).toEqual([]);
      });

      it("says written, not imported, when no engine is up to take it", async () => {
        await run({ noLoadedEngines: true });
        expect(h.state.messages.join(" ")).toContain("wrote 2 new words from en.dic");
        expect(h.state.messages.join(" ")).toContain("has not taken them into use yet");
        expect(h.state.messages.join(" ")).not.toContain("imported");
      });

      it("still tells what was left out and ignored when every list is refused", async () => {
        await run(
          {
            wordListsError: { code: "bad_request", message: "no source holds en" },
            listRefusals: new WordListRefusals(() => {}),
          },
          { keptIgnored: 1, skipped: [{ entry: "c d", line: 3 }] },
        );
        expect(h.state.messages).toEqual([
          'Vern: 1 already on your ignored list stays ignored. PanGloss left out 1 entry that holds white space (first: "c d", line 3).',
        ]);
      });

      it("says nothing new was found when there is nothing to write and no engine is up", async () => {
        await run({ noLoadedEngines: true }, { added: 0 });
        expect(h.state.messages).toEqual(["Vern: found no new words in en.dic."]);
      });
    });

    it("tells the person, and writes nothing, when the file is one PanGloss would refuse", async () => {
      const t = await setup();
      h.state.root = "/ws";
      memLists.refuseWrite = 'word lists: "format" is missing; expected "pangloss-word-lists/v2"';
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.addWord")(d.uri, "en", "bad");
      expect(memLists.writes).toEqual([]);
      expect(t.wordLists).toEqual([]);
      expect(h.state.warnings.at(-1)?.message).toContain("word-lists.en.toml");
      expect(h.state.warnings.at(-1)?.message).toContain('"format" is missing');
      expect(h.state.warnings.at(-1)?.message).toContain('"bad"');
    });

    it("names the word it could not write, whatever stopped the write (#696)", async () => {
      await setup();
      h.state.root = "/ws";
      memLists.failWrite = "EACCES: permission denied";
      await cmd("vern.spell.addWord")(mkDoc("a.txt", 1, "bad").uri, "en", "bad");
      expect(h.state.warnings.at(-1)?.message).toBe(
        'Vern: could not add "bad" to .pangloss/word-lists.en.toml: EACCES: permission denied',
      );
    });

    it("names a few of a long list it could not ignore, and how many more", async () => {
      const t = await setup();
      h.state.root = "/ws";
      memLists.failWrite = "EACCES: permission denied";
      const words = ["a", "b", "c", "d", "e"];
      expect(await t.feature.ignoreWords("/ws", "en", words)).toBe(false);
      expect(h.state.warnings.at(-1)?.message).toBe(
        'Vern: could not ignore "a", "b", "c" and 2 more in .pangloss/word-lists.en.toml: EACCES: permission denied',
      );
    });

    it("adds a batch of accepted words in one write and reports failures clearly (#570)", async () => {
      const t = await setup();
      h.state.root = "/ws";
      const words = ["alpha", "beta", "gamma"];
      expect(await t.feature.addWords("/ws", "en", words)).toBe(true);
      expect(memLists.writes).toEqual([
        { root: "/ws", lang: "en", kind: "accepted", words: ["alpha", "beta", "gamma"] },
      ]);
      expect(t.wordLists).toEqual([{ document: "accepted:alpha,beta,gamma|ignored:" }]);

      memLists.failWrite = "EACCES: permission denied";
      expect(await t.feature.addWords("/ws", "en", ["a", "b", "c", "d"])).toBe(false);
      expect(h.state.warnings.at(-1)?.message).toBe(
        'Vern: could not add "a", "b", "c" and 1 more to .pangloss/word-lists.en.toml: EACCES: permission denied',
      );
    });

    it("keeps the ignored list of a project-less span at the default file and sends it nowhere", async () => {
      const t = await setup();
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      await cmd("vern.spell.ignoreWord")(d.uri, "default", "bad");
      expect(t.wordLists).toEqual([]);
    });

    describe("a list file changing on disk", () => {
      it("sends the file as it is to the engine that is up, with nothing redrawn by Vern", async () => {
        const t = await setup();
        h.state.root = "/ws";
        memLists.lists.set("en", { accepted: new Set(["a", "b"]), ignored: new Set(["c"]) });
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(memLists.invalidated).toEqual(["/ws/.pangloss/word-lists.en.toml"]);
        expect(t.wordLists).toEqual([{ document: "accepted:a,b|ignored:c" }]);
        fire("watchCreate", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(t.wordLists).toHaveLength(2);
      });

      it("sends an empty canonical document for a language whose file was deleted", async () => {
        const t = await setup();
        h.state.root = "/ws";
        fire("watchDelete", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(t.wordLists).toEqual([
          {
            document:
              'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = []\nignored = []\n',
          },
        ]);
      });

      it("tells the Words view the words a hand edit or a delete changed, once the engine has the file", async () => {
        const t = await setup();
        h.state.root = "/ws";
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        memLists.lists.set("en", { accepted: new Set(["a"]), ignored: new Set(["c"]) });
        // The lists as held: read once, as the Words view's lookup does.
        await t.feature.ignoredWords("/ws", "en");
        memLists.lists.set("en", { accepted: new Set(["a", "b"]), ignored: new Set() });
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(told.sort()).toEqual(["b", "c"]);
        expect(t.wordLists).toHaveLength(1);

        told.length = 0;
        memLists.lists.clear();
        fire("watchDelete", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(told.sort()).toEqual(["a", "b"]);
      });

      it("tells nothing for Vern's own write, which the watcher then reports", async () => {
        const t = await setup();
        h.state.root = "/ws";
        const d = mkDoc("a.txt", 1, "bad");
        await cmd("vern.spell.addWord")(d.uri, "en", "bad");
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(told).toEqual([]);
      });

      it("still tells the Words view about pulled words when Add word runs before the pull's file event (#697)", async () => {
        const t = await setup();
        h.state.root = "/ws";
        memLists.lists.set("en", { accepted: new Set(["a"]), ignored: new Set() });
        await t.feature.ignoredWords("/ws", "en");
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        // A pull updates the file on disk before VS Code delivers its watcher event.
        memLists.lists.set("en", { accepted: new Set(["a", "pulled"]), ignored: new Set() });
        await cmd("vern.spell.addWord")(mkDoc("a.txt", 1, "mine").uri, "en", "mine");
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(told.sort()).toEqual(["mine", "pulled"]);
      });

      it("still tells the Words view about other pulled words when Add word picks a word already in the pull (#697)", async () => {
        const t = await setup();
        h.state.root = "/ws";
        memLists.lists.set("en", { accepted: new Set(["a"]), ignored: new Set() });
        await t.feature.ignoredWords("/ws", "en");
        const told: string[] = [];
        t.feature.onIgnoreChanged((w) => told.push(w));
        memLists.lists.set("en", {
          accepted: new Set(["a", "pulled", "other"]),
          ignored: new Set(),
        });
        await cmd("vern.spell.addWord")(mkDoc("a.txt", 1, "pulled").uri, "en", "pulled");
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(told.sort()).toEqual(["other", "pulled"]);
      });

      it("passes a .pangloss folder create and delete through watchPangloss to listChanged (#697)", async () => {
        const root = mkdtempSync(join(tmpdir(), "vern-spell-folder-"));
        try {
          const dir = join(root, ".pangloss");
          const file = join(dir, "word-lists.en.toml");
          h.state.root = root;
          const t = await setup();
          const told: string[] = [];
          t.feature.onIgnoreChanged((w) => told.push(w));
          await t.feature.ignoredWords(root, "en");
          mkdirSync(dir);
          writeFileSync(file, 'format = "pangloss-word-lists/v2"\nlanguage = "en"\n');
          memLists.lists.set("en", { accepted: new Set(["pulled"]), ignored: new Set() });
          fire("folderCreate", { fsPath: dir });
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(1);
          expect(told).toEqual(["pulled"]);

          told.length = 0;
          rmSync(dir, { recursive: true });
          memLists.lists.clear();
          fire("folderDelete", { fsPath: dir });
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(2);
          expect(told).toEqual(["pulled"]);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      });

      it("does not let an earlier pushLists mask a newer start-loaded list when swapping back (#697)", async () => {
        const root = mkdtempSync(join(tmpdir(), "vern-spell-swap-"));
        try {
          const dir = join(root, ".pangloss");
          const file = join(dir, "word-lists.en.toml");
          const v2 = "accepted:a,v2|ignored:";
          const v3 = "accepted:a,v3|ignored:";
          h.state.root = root;
          const t = await setup();
          mkdirSync(dir);
          writeFileSync(file, v2);
          memLists.lists.set("en", { accepted: new Set(["a", "v2"]), ignored: new Set() });
          fire("watchChange", listFile(file));
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(1);

          // File moves to v3 without a watcher event, then a restarted grammar loads v3.
          t.feature.noteListSent(file, v3);
          // Folder swaps back to v2: matches watchPangloss's known text, but not the start-loaded v3.
          writeFileSync(file, v2);
          fire("folderChange", { fsPath: dir });
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(2);
          expect(t.wordLists[1]).toEqual({ document: v2 });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      });

      it("drops start-loaded entries on ENOENT and forgetListSent so an unseen file triggers no spurious delete (#697)", async () => {
        const root = mkdtempSync(join(tmpdir(), "vern-spell-forget-"));
        try {
          const dir = join(root, ".pangloss");
          const file = join(dir, "word-lists.en.toml");
          h.state.root = root;
          const t = await setup();
          // File was never seen by watchPangloss, only recorded via noteListSent at grammar start.
          t.feature.noteListSent(file, "accepted:a|ignored:");
          t.feature.noteListSent(file, undefined);
          fire("folderDelete", { fsPath: dir });
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(0);

          t.feature.noteListSent(file, "accepted:a|ignored:");
          t.feature.forgetListSent();
          fire("folderDelete", { fsPath: dir });
          await vi.advanceTimersByTimeAsync(10);
          expect(t.wordLists).toHaveLength(0);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      });

      it("ignores a file of another folder and the project-less default file", async () => {
        const t = await setup();
        h.state.root = "/ws";
        fire("watchChange", listFile("/other/.pangloss/word-lists.en.toml"));
        fire("watchChange", listFile("/ws/.pangloss/word-lists.default.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(t.wordLists).toEqual([]);
      });

      it("does not wake an engine that is not up", async () => {
        const t = await setup(undefined, undefined, { noLoadedEngines: true });
        h.state.root = "/ws";
        memLists.lists.set("en", { accepted: new Set(["a"]), ignored: new Set() });
        fire("watchChange", listFile("/ws/.pangloss/word-lists.en.toml"));
        await vi.advanceTimersByTimeAsync(10);
        expect(t.wordLists).toEqual([]);
        expect(h.state.diagnostics.size).toBe(0);
      });
    });
  });

  describe("typing hold-back (Q14a)", () => {
    it("hides squiggle & paintMarks while editing a word and redraws on caret exit with 0 check calls", async () => {
      const fix = {
        word: "kitabu",
        changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
      };
      const t = await setup((w) =>
        w === "ok"
          ? { status: "accepted" }
          : w.includes("\u0430")
            ? { status: "wrong-script", fix }
            : { status: "misspelled" },
      );
      const d = mkDoc("hold.txt", 1, "kit\u0430bu ok");
      const editor = {
        document: d,
        visibleRanges: [
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, d.text.length)),
        ],
        selections: [new vscode.Selection(new vscode.Position(0, 6), new vscode.Position(0, 6))],
        setDecorations: (_t: unknown, r: unknown[]) => void h.state.painted.push(r),
      };
      h.state.docs = [d];
      h.state.editors = [editor];
      h.state.active = editor;
      t.openDocs?.open(d as never);

      // Initial check settles with 1 diagnostic and 1 painted mark.
      await shown(d);
      expect(h.state.diagnostics.get("file:///hold.txt")).toHaveLength(1);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(1);

      // Edit inside word ("kitаbu" -> "kitаbus"): squiggle & paintMarks hide immediately while caret is in [0, 7].
      d.text = "kit\u0430bus ok";
      d.version = 2;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 6, rangeLength: 0, text: "s" }],
      });
      expect(h.state.diagnostics.get("file:///hold.txt")).toEqual([]);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(0);

      // Re-check finishes while caret is still inside the edited word -> raw finding stored, still hidden from draw!
      await vi.advanceTimersByTimeAsync(600);
      expect(t.feature.findings(d.uri as never)).toHaveLength(1);
      expect(h.state.diagnostics.get("file:///hold.txt")).toEqual([]);
      const checksAfterEdit = t.asks.check;

      // Move caret outside [0, 7] -> squiggle & paintMarks reappear immediately with 0 check calls!
      editor.selections = [
        new vscode.Selection(new vscode.Position(0, 8), new vscode.Position(0, 8)),
      ];
      fire("selection", { textEditor: editor, selections: editor.selections });
      expect(h.state.diagnostics.get("file:///hold.txt")).toHaveLength(1);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(1);
      expect(t.asks.check).toBe(checksAfterEdit);
    });

    it("clicking or arrowing onto an existing misspelling without editing keeps squiggle and Ctrl+. quick fixes", async () => {
      await setup(undefined, { suggestions: ["good"], choices: [] });
      const d = mkDoc("nav.txt", 1, "bad ok");
      const editor = {
        document: d,
        visibleRanges: [
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, d.text.length)),
        ],
        selections: [new vscode.Selection(new vscode.Position(0, 5), new vscode.Position(0, 5))],
        setDecorations: (_t: unknown, r: unknown[]) => void h.state.painted.push(r),
      };
      h.state.docs = [d];
      h.state.editors = [editor];
      h.state.active = editor;

      const diags = await shown(d);
      expect(diags).toHaveLength(1);

      // Arrow onto "bad" without editing -> squiggle and quick fixes stay active!
      editor.selections = [
        new vscode.Selection(new vscode.Position(0, 1), new vscode.Position(0, 1)),
      ];
      fire("selection", { textEditor: editor, selections: editor.selections });
      expect(h.state.diagnostics.get("file:///nav.txt")).toHaveLength(1);
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as { title: string }[];
      expect(acts[0]?.title).toBe('Change to "good"');
    });

    it("restores squiggle & paintMarks on space while stale === true with 0 check calls", async () => {
      const fix = {
        word: "kitabu",
        changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
      };
      const t = await setup((w) =>
        w === "ok"
          ? { status: "accepted" }
          : w.includes("\u0430")
            ? { status: "wrong-script", fix }
            : { status: "misspelled" },
      );
      const d = mkDoc("space-stale.txt", 1, "kit\u0430bu");
      const editor = {
        document: d,
        visibleRanges: [
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, d.text.length)),
        ],
        selections: [new vscode.Selection(new vscode.Position(0, 6), new vscode.Position(0, 6))],
        setDecorations: (_t: unknown, r: unknown[]) => void h.state.painted.push(r),
      };
      h.state.docs = [d];
      h.state.editors = [editor];
      h.state.active = editor;
      t.openDocs?.open(d as never);

      await shown(d);
      expect(h.state.diagnostics.get("file:///space-stale.txt")).toHaveLength(1);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(1);
      const checksBefore = t.asks.check;

      // Keystroke 1 inside word hides squiggle and marks (doc becomes stale: v2 != v1).
      d.text = "kit\u0430bus";
      d.version = 2;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 6, rangeLength: 0, text: "s" }],
      });
      expect(h.state.diagnostics.get("file:///space-stale.txt")).toEqual([]);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(0);

      // Immediately type space before recheck finishes (still stale: v3 != v1): restores squiggle & marks with 0 checks.
      d.text = "kit\u0430bus ";
      d.version = 3;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 7, rangeLength: 0, text: " " }],
      });
      expect(h.state.diagnostics.get("file:///space-stale.txt")).toHaveLength(1);
      expect((h.state.painted.at(-1) as unknown[]).length).toBe(1);
      expect(t.asks.check).toBe(checksBefore);
    });

    it("preserves non-held findings across stale redraws after rechecking while a preceding word is held", async () => {
      const t = await setup((w) =>
        w === "ok" ? { status: "accepted" } : { status: "misspelled" },
      );
      const d = mkDoc("shift.txt", 1, "bad second ok");
      const editor = {
        document: d,
        visibleRanges: [
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, d.text.length)),
        ],
        selections: [new vscode.Selection(new vscode.Position(0, 3), new vscode.Position(0, 3))],
        setDecorations: (_t: unknown, r: unknown[]) => void h.state.painted.push(r),
      };
      h.state.docs = [d];
      h.state.editors = [editor];
      h.state.active = editor;
      t.openDocs?.open(d as never);

      await shown(d);
      expect(h.state.diagnostics.get("file:///shift.txt")).toHaveLength(2);

      // Edit preceding held word ("bad" -> "badx"): only "bad" hides; "second" remains visible.
      d.text = "badx second ok";
      d.version = 2;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 3, rangeLength: 0, text: "x" }],
      });
      expect(h.state.diagnostics.get("file:///shift.txt")).toHaveLength(1);

      // Recheck finishes while "badx" is still held (m.findings = [badx, second]).
      await vi.advanceTimersByTimeAsync(600);
      expect(h.state.diagnostics.get("file:///shift.txt")).toHaveLength(1);

      // Next keystroke inside "badx" ("badxy") makes m.doc stale again: m.indexes must stay aligned with m.findings
      // so "second" stays visible (not dropped/shifted by stale held indexing!).
      d.text = "badxy second ok";
      d.version = 3;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 4, rangeLength: 0, text: "y" }],
      });
      const diagsWhileHeld = h.state.diagnostics.get("file:///shift.txt") as {
        range: vscode.Range;
      }[];
      expect(diagsWhileHeld).toHaveLength(1);
      // Stale window preserves the v2 "second" diagnostic at [5, 11) rather than shifting/dropping it.
      expect(diagsWhileHeld[0]?.range.start.character).toBe(5);
      expect(diagsWhileHeld[0]?.range.end.character).toBe(11);

      // Typing space clears hold-back while stale and restores both diagnostics immediately with 0 checks.
      const checksBeforeSpace = t.asks.check;
      d.text = "badxy  second ok";
      d.version = 4;
      t.openDocs?.change(d as never, []);
      fire("change", {
        document: d,
        contentChanges: [{ rangeOffset: 5, rangeLength: 0, text: " " }],
      });
      expect(h.state.diagnostics.get("file:///shift.txt")).toHaveLength(2);
      expect(t.asks.check).toBe(checksBeforeSpace);
    });
  });

  describe("degradation ladder (ADR 0005 §1-§2)", () => {
    it("surfaces Block.oversize info diagnostic without reading the line and offers Check anyway", async () => {
      await setup();
      const longLine = `${"a".repeat(100_010)} bad`;
      const d = mkDoc("long.txt", 1, longLine);
      h.state.docs = [d];
      const diags = await shown(d);
      expect(diags).toHaveLength(1);
      expect(diags[0]?.code).toBe("blocks.line-too-long");
      expect(diags[0]?.severity).toBe(2);

      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as { title: string; command?: { command: string; arguments: unknown[] } }[];
      expect(acts[0]?.title).toBe("Check anyway");
      expect(acts[0]?.command?.command).toBe(CHECK_OVERSIZE_COMMAND);

      await (h.state.commands.get(CHECK_OVERSIZE_COMMAND) as (...a: unknown[]) => void)(
        ...(acts[0]?.command?.arguments ?? []),
      );
      await vi.advanceTimersByTimeAsync(100);
      const after = h.state.diagnostics.get("file:///long.txt") as { code: string }[];
      expect(after.map((x) => x.code)).toEqual(["notRecognized", "notRecognized"]);
    });

    it("keeps Check anyway while the part is edited, until the document closes (vern#629)", async () => {
      const t = await setup();
      const long = `bad ${"a".repeat(100_010)} mid ${"b".repeat(100_010)}`;
      const d = mkDoc("long.txt", 1, long);
      h.state.docs = [d];
      t.openDocs?.open(d as never);
      const marks = () =>
        h.state.diagnostics.get(d.uri.toString()) as { code: string; range: vscode.Range }[];
      const codes = () => marks().map((x) => x.code);
      const edit = async (at: number, length: number, text: string) => {
        d.text = d.text.slice(0, at) + text + d.text.slice(at + length);
        d.version++;
        t.openDocs?.change(d as never, []);
        fire("change", {
          document: d,
          contentChanges: [{ rangeOffset: at, rangeLength: length, text }],
        });
        await vi.advanceTimersByTimeAsync(600);
      };
      const tooLong = () => codes().filter((c) => c.startsWith("blocks."));
      const bad = () =>
        marks().filter((x) => x.range.end.character - x.range.start.character === 3).length;

      await shown(d);
      const diags = marks();
      const acts = (await h.state.provider?.provideCodeActions(
        d,
        undefined,
        { diagnostics: diags, only: undefined },
        { onCancellationRequested: () => {} },
      )) as { command: { arguments: unknown[] } }[];
      (h.state.commands.get(CHECK_OVERSIZE_COMMAND) as (...a: unknown[]) => void)(
        ...(acts[0]?.command.arguments ?? []),
      );
      await vi.advanceTimersByTimeAsync(600);
      expect(tooLong()).toEqual([]);
      expect(bad()).toBe(2);

      await edit(10, 0, "a"); // type inside
      expect(tooLong()).toEqual([]);
      expect(bad()).toBe(2);
      await edit(10, 1, ""); // undo
      expect(tooLong()).toEqual([]);
      await edit(0, 0, "new line\n"); // above
      expect(tooLong()).toEqual([]);
      await edit(d.text.indexOf(" mid "), 1, "\n"); // split in two
      expect(tooLong()).toEqual([]);
      expect(codes().length).toBeGreaterThan(3);

      // Another document with the same text was not chosen.
      const other = mkDoc("other.txt", 1, long);
      h.state.docs = [d, other];
      t.openDocs?.open(other as never);
      expect((await shown(other)).map((x) => (x as { code: string }).code)).toEqual([
        "blocks.line-too-long",
      ]);

      t.openDocs?.close(d as never);
      fire("close", d);
      d.text = long;
      t.openDocs?.open(d as never);
      await shown(d);
      expect(codes()).toEqual(["blocks.line-too-long"]);
    });

    it("offers Stop checking this part where the cursor is in a checked one, and takes the choice back (vern#671)", async () => {
      await setup();
      const longLine = `${"a".repeat(100_010)} bad`;
      const d = mkDoc("long.txt", 1, `bad\n\n${longLine}`);
      h.state.docs = [d];
      const diags = await shown(d);
      const notice = diags.filter((x) => String(x.code).startsWith("blocks."));
      type Act = { title: string; command?: { command: string; arguments: unknown[] } };
      const actionsAt = async (line: number, character: number) => {
        const at = new vscode.Position(line, character);
        return (await h.state.provider?.provideCodeActions(
          d,
          new vscode.Range(at, at),
          { diagnostics: [], only: undefined },
          { onCancellationRequested: () => {} },
        )) as Act[];
      };
      const stops = async (line: number, character: number) =>
        (await actionsAt(line, character)).filter((a) => a.title === "Stop checking this part");
      expect(await stops(2, 10)).toEqual([]);

      const run = async (a: Act | undefined) => {
        await (h.state.commands.get(a?.command?.command ?? "") as (...x: unknown[]) => void)(
          ...(a?.command?.arguments ?? []),
        );
        await vi.advanceTimersByTimeAsync(600);
      };
      const offered = (await h.state.provider?.provideCodeActions(
        d,
        (notice[0] as { range?: vscode.Range }).range,
        { diagnostics: notice, only: undefined },
        { onCancellationRequested: () => {} },
      )) as Act[];
      await run(offered[0]);
      const codes = () =>
        (h.state.diagnostics.get("file:///long.txt") as { code: string }[]).map((x) => x.code);
      expect(codes()).toEqual(["notRecognized", "notRecognized", "notRecognized"]);
      expect(await stops(0, 1)).toEqual([]);

      const [stop] = await stops(2, 10);
      await run(stop);
      expect(codes()).toEqual(["notRecognized", "blocks.line-too-long"]);
      expect(await stops(2, 10)).toEqual([]);
    });

    it("degrades > 20 MB file to visible blocks only and checks whole file after Check whole anyway", async () => {
      const t = await setup();
      const pad = "ok ".repeat(100);
      // 3 blocks, > 20 MB via sparse lineCount/length-heavy content (> 300,000 lines).
      const lines = ["bad0", ...Array.from({ length: 300_005 }, () => "ok"), "", "badTail"];
      const d = mkDoc("huge.txt", 1, lines.join("\n"));
      const editor = {
        document: d,
        visibleRanges: [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(5, 0))],
        setDecorations: () => {},
      };
      h.state.docs = [d];
      h.state.editors = [editor];
      h.state.active = editor;

      await shown(d);
      expect(t.feature.isVisibleOnly(d as never)).toBe(true);
      expect(h.state.messages.some((m) => m.includes("very large"))).toBe(true);
      expect(t.feature.findings(d.uri as never).map((f) => f.word)).toEqual(["bad0"]);
      expect(pad.length).toBeGreaterThan(0);

      (h.state.commands.get(CHECK_WHOLE_FILE_COMMAND) as (u: unknown) => void)(d.uri);
      await vi.advanceTimersByTimeAsync(100);
      expect(t.feature.isVisibleOnly(d as never)).toBe(false);
      expect(t.feature.findings(d.uri as never).map((f) => f.word)).toEqual(["bad0", "badTail"]);
    });
  });
});

// #283: what VS Code is given for big documents.
describe("features/spellcheck window for big documents (#283)", () => {
  const FINDINGS = 3000;
  const bigDoc = (name: string, n = FINDINGS) => mkDoc(name, 1, "bad ".repeat(n));
  const count = (d: { uri: { toString(): string } }) =>
    (h.state.diagnostics.get(d.uri.toString()) ?? []).length;
  const open = async (d: MockTextDocument) => {
    h.state.docs.push(d);
    fire("open", d);
    await vi.advanceTimersByTimeAsync(700);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.root = undefined;
    h.state.active = undefined;
    h.state.editors = [];
    h.state.messages = [];
    h.state.noEngine = false;
    h.state.hasProject = true;
    h.state.maxSet = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("one big document gets the whole window of 900", async () => {
    await setup();
    const a = bigDoc("a.txt");
    await open(a);
    expect(count(a)).toBe(900);
  });

  it("every big document gets its own window of 900, and a small one is whole", async () => {
    await setup();
    const a = bigDoc("a.txt");
    const b = bigDoc("b.txt");
    const small = bigDoc("small.txt", 300);
    await open(a);
    await open(b);
    await open(small);
    expect(count(a)).toBe(900);
    expect(count(b)).toBe(900);
    expect(count(small)).toBe(300);
    expect(h.state.maxSet).toBeLessThan(1000);
  });

  it("an edit keeps the old window until the recheck lands, and Next/Previous say so", async () => {
    const t = await setup();
    const a = bigDoc("a.txt");
    await open(a);
    const before = h.state.diagnostics.get("file:///a.txt");
    expect(before).toHaveLength(900);
    a.version = 2;
    t.openDocs.change(a as never, []);
    fire("shown");
    await vi.advanceTimersByTimeAsync(300);
    const b = bigDoc("b.txt");
    await open(b);
    expect(h.state.diagnostics.get("file:///a.txt")).toBe(before);

    const sel = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
    h.state.active = { document: a, selection: sel, revealRange: () => {} };
    for (const cmd of ["vern.spell.nextMisspelling", "vern.spell.previousMisspelling"]) {
      const got = await (h.state.commands.get(cmd) as () => Promise<unknown>)();
      expect(got).toBeUndefined();
    }
    expect(h.state.messages.filter((m) => m.includes("checking the edited text"))).toHaveLength(2);

    a.text = `x ${a.text}`;
    a.version = 3;
    t.openDocs.change(a as never, []);
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "x " }],
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(count(a)).toBe(900);
    expect(h.state.diagnostics.get("file:///a.txt")).not.toBe(before);
    const next = await (
      h.state.commands.get("vern.spell.nextMisspelling") as () => Promise<unknown>
    )();
    expect(next).toMatchObject({ start: 2 });
  });

  it("patchWordLists skips an errored loaded engine and falls back to ready, loading, or quietEngine", async () => {
    const calls: string[] = [];
    const makeEngine = (name: string, kind: "error" | "ready" | "loading") =>
      ({
        state: { kind },
        onStateChange: () => () => {},
        patchWordLists: async () => {
          calls.push(name);
          return {
            ok: true as const,
            value: {
              language: "en",
              sourceSha256: "0".repeat(64),
              accepted: 1,
              ignored: 0,
              changed: false,
              documentChanged: true,
              patchedDocument:
                'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = ["a"]\nignored = []\n',
            },
          };
        },
      }) as unknown as PanGlossEngine;

    let loaded = [
      { project: "/err", engine: makeEngine("err", "error"), vernacular: ["en"] },
      { project: "/loading", engine: makeEngine("loading", "loading"), vernacular: ["en"] },
      { project: "/ready", engine: makeEngine("ready", "ready"), vernacular: ["en"] },
    ];
    register(
      { subscriptions: [], extensionPath: "/ext" } as never,
      {
        shown: {
          textEditors: () => [],
          views: () => [],
          editors: {
            active: () => undefined,
            onDidChangeSelection: () => ({ dispose: () => {} }),
            onDidChangeVisibleRanges: () => ({ dispose: () => {} }),
            onDidChangeVisible: () => ({ dispose: () => {} }),
          },
        },
        analysis: () => undefined,
        languages: { resolve: () => ({ ok: true, value: { spans: [] } }) },
        routing: async () => ({ catalog: [] }),
        quietEngine: async () => makeEngine("quiet", "ready"),
        hasProject: () => true,
        openDocs: {
          onInvalidate: () => () => {},
          onClose: () => () => {},
        },
        onLanguagesChange: () => ({ dispose: () => {} }),
        onEngineChange: () => ({ dispose: () => {} }),
        loadedEngines: () => loaded,
        log: () => {},
      } as never,
    );
    const req = { language: "en", edits: [{ op: "add", list: "accepted", words: ["a"] }] };
    await memLists.patch?.(req);
    expect(calls).toEqual(["ready"]);

    loaded = [
      { project: "/err", engine: makeEngine("err", "error"), vernacular: ["en"] },
      { project: "/loading", engine: makeEngine("loading", "loading"), vernacular: ["en"] },
    ];
    await memLists.patch?.(req);
    expect(calls).toEqual(["ready", "loading"]);

    loaded = [{ project: "/err", engine: makeEngine("err", "error"), vernacular: ["en"] }];
    await memLists.patch?.(req);
    expect(calls).toEqual(["ready", "loading", "quiet"]);
  });

  it("lazily syncs documentStats on Quick Fix, dedupes by version, resyncs on edit, and closes on doc close", async () => {
    const s = await setup(
      (w) => ({ status: w === "tga" ? "misspelled" : "accepted" }),
      { suggestions: ["taga", "ga"], choices: [] },
      { documentStats: true },
    );
    const d = mkDoc("a.txt", 1, "tga taga taga");
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    const diags = (h.state.diagnostics.get(d.uri.toString()) ?? []) as never[];
    expect(diags).toHaveLength(1);
    // Zero IPC on check / open.
    expect(s.documentStatsCalls).toEqual([]);

    const askFix = (doc: typeof d, diag: unknown) =>
      h.state.provider?.provideCodeActions(
        doc,
        undefined,
        { diagnostics: [diag], only: undefined },
        { onCancellationRequested: () => {} },
      );

    await askFix(d, diags[0]);
    expect(s.documentStatsCalls).toMatchObject([
      { documentId: "file:///a.txt", replace: "tga taga taga", maxChecks: 0 },
    ]);
    expect(s.suggestDocumentIds).toEqual(["file:///a.txt"]);

    // Same version: no redundant replace call.
    await askFix(d, diags[0]);
    expect(s.documentStatsCalls).toHaveLength(1);
    expect(s.suggestDocumentIds).toEqual(["file:///a.txt", "file:///a.txt"]);

    // Version bump: resync replace before suggest.
    d.version = 2;
    d.text = "tga taga taga taga";
    s.openDocs.change(d as never, []);
    fire("change", {
      document: d,
      contentChanges: [{ rangeOffset: 13, rangeLength: 0, text: " taga" }],
    });
    await vi.advanceTimersByTimeAsync(1500);
    const diags2 = (h.state.diagnostics.get(d.uri.toString()) ?? []) as never[];
    expect(diags2).toHaveLength(1);
    await askFix(d, diags2[0]);
    expect(s.documentStatsCalls).toHaveLength(2);
    expect(s.documentStatsCalls[1]).toMatchObject({
      documentId: "file:///a.txt",
      replace: "tga taga taga taga",
      maxChecks: 0,
    });

    // Document close sends close: true.
    fire("close", d);
    await Promise.resolve();
    expect(s.documentStatsCalls.at(-1)).toEqual({ documentId: "file:///a.txt", close: true });
    s.dispose();
  });

  it("degrades quietly to omitting documentId when documentStats fails", async () => {
    const s = await setup(
      (w) => ({ status: w === "tga" ? "misspelled" : "accepted" }),
      { suggestions: ["taga"], choices: [] },
      { documentStats: "fail" },
    );
    const d = mkDoc("b.txt", 1, "tga");
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    const diags = (h.state.diagnostics.get(d.uri.toString()) ?? []) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string }[];
    expect(s.documentStatsCalls).toHaveLength(1);
    expect(s.suggestDocumentIds).toEqual([undefined]);
    expect(acts.some((a) => a.title.includes("taga"))).toBe(true);
    s.dispose();
  });

  it("retries without documentId and evicts tracking on document_unknown so Quick Fix still succeeds", async () => {
    const s = await setup(
      (w) => ({ status: w === "tga" ? "misspelled" : "accepted" }),
      { suggestions: ["taga"], choices: [] },
      { documentStats: "unknownOnce" },
    );
    const d = mkDoc("c.txt", 1, "tga");
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    const diags = (h.state.diagnostics.get(d.uri.toString()) ?? []) as never[];

    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string }[];
    expect(acts.some((a) => a.title.includes("taga"))).toBe(true);
    expect(s.suggestDocumentIds).toEqual(["file:///c.txt", undefined]);
    expect(s.documentStatsCalls).toHaveLength(1);

    // Because document_unknown evicted c.txt, the next Quick Fix at the same version resyncs replace.
    await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    );
    expect(s.documentStatsCalls).toHaveLength(2);
    expect(s.suggestDocumentIds).toEqual(["file:///c.txt", undefined, "file:///c.txt"]);
    s.dispose();
  });
});
