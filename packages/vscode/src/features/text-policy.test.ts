import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FakeEngine,
  type RequestOptions,
  type Result,
  type TextPolicyOutcome,
  type TextPolicyRequest,
  textPolicyPath,
  textPolicyRequests,
} from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Item = {
  label: string;
  key?: string;
  on?: boolean;
  open?: boolean;
  kind?: number;
  description?: string;
  buttons?: unknown[];
  list?: string;
  menu?: { action: string };
  use?: boolean;
  back?: boolean;
};

const h = vi.hoisted(() => ({
  command: undefined as (() => Promise<void>) | undefined,
  handlers: {} as Record<string, (uri: { fsPath: string }) => void>,
  /** The watcher of the `.pangloss` folder itself. */
  folder: {} as Record<string, (uri: { fsPath: string }) => void>,
  picks: [] as unknown[],
  warnings: [] as string[],
  infos: [] as string[],
  shown: [] as string[],
  statOk: true,
  languageAnswer: undefined as string | undefined,
  languageAsked: [] as unknown[],
  engineAsked: 0,
  /** A grammar has come up (a start, or a restart). */
  ready: (() => {}) as () => void,
  /** No grammar is up: `loadedEngines` is empty. */
  noneUp: false,
}));

vi.mock("vscode", () => {
  class ThemeIcon {
    readonly id: string;
    constructor(id: string) {
      this.id = id;
    }
  }
  return {
    ThemeIcon,
    QuickPickItemKind: { Separator: -1, Default: 0 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    commands: {
      registerCommand: (_id: string, fn: () => Promise<void>) => {
        h.command = fn;
        return { dispose() {} };
      },
    },
    workspace: {
      createFileSystemWatcher: (glob: string) => {
        const to = glob.endsWith("/.pangloss") ? h.folder : h.handlers;
        const on = (event: string) => (fn: (u: { fsPath: string }) => void) => {
          to[event] = fn;
          return { dispose() {} };
        };
        return {
          dispose() {},
          onDidChange: on("change"),
          onDidCreate: on("create"),
          onDidDelete: on("delete"),
        };
      },
      fs: {
        stat: async () => {
          if (!h.statOk) throw new Error("ENOENT");
          return {};
        },
      },
      openTextDocument: async (u: { fsPath: string }) => ({
        uri: u,
        lineCount: 0,
        lineAt: () => ({ text: "" }),
      }),
    },
    window: {
      showQuickPick: async (items: { label: string }[], o: unknown) => {
        h.languageAsked.push({ items, o });
        return items.find((i) => i.label === h.languageAnswer);
      },
      showWarningMessage: async (m: string) => {
        h.warnings.push(m);
        return undefined;
      },
      showInformationMessage: (m: string) => void h.infos.push(m),
      showTextDocument: async (u: { fsPath?: string; uri?: { fsPath: string } }) =>
        void h.shown.push(u.uri?.fsPath ?? u.fsPath ?? ""),
      createQuickPick: () => {
        const pick = {
          title: "",
          placeholder: "",
          items: [] as Item[],
          selectedItems: [] as Item[],
          busy: false,
          value: "",
          activeItems: [] as Item[],
          matchOnDescription: false,
          change: undefined as (() => void) | undefined,
          onDidChangeValue(fn: () => void) {
            pick.change = fn;
          },
          accept: undefined as (() => void) | undefined,
          button: undefined as ((e: { item: Item }) => void) | undefined,
          hide: undefined as (() => void) | undefined,
          onDidAccept(fn: () => void) {
            pick.accept = fn;
          },
          onDidTriggerItemButton(fn: (e: { item: Item }) => void) {
            pick.button = fn;
          },
          onDidHide(fn: () => void) {
            pick.hide = fn;
          },
          show() {},
          dispose() {},
        };
        h.picks.push(pick);
        return pick;
      },
    },
  };
});

import { register } from "./text-policy.ts";

type Pick = {
  value: string;
  change(): void;
  title: string;
  placeholder: string;
  items: Item[];
  selectedItems: Item[];
  accept(): void;
  button(e: { item: Item; button?: unknown }): void;
  hide(): void;
};

const dirs: string[] = [];
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vern-feature-policy-"));
  dirs.push(root);
  h.command = undefined;
  h.handlers = {};
  h.folder = {};
  h.picks = [];
  h.warnings = [];
  h.infos = [];
  h.shown = [];
  h.statOk = true;
  h.languageAnswer = undefined;
  h.languageAsked = [];
  h.engineAsked = 0;
  h.noneUp = false;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake that refuses, as PanGloss does, a document with a joiners delta in it or one that contains `bad`. */
class RefusingEngine extends FakeEngine {
  bad: string[] = [];
  /** While set, a document is not answered at all: what a serve that is down gives. */
  down: { code: string; message: string } | undefined;
  /** Called with the document just before it is refused (a hand edit made meanwhile, in a test). */
  hook: ((document: string) => void) | undefined;
  override async textPolicy(
    request: TextPolicyRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    const doc = (request as { document?: string }).document;
    if (doc !== undefined && this.down) return { ok: false, error: this.down };
    if (
      doc !== undefined &&
      (doc.includes("[segmentation.joiners]") || this.bad.some((b) => doc.includes(b)))
    ) {
      this.hook?.(doc);
      return {
        ok: false,
        error: {
          code: "bad_request",
          message: doc.includes("[segmentation.joiners]")
            ? "segmentation.joiners: duplicate entry at 6:1"
            : "the other file is broken at 1:1",
        },
      };
    }
    return super.textPolicy(request, opts);
  }
}

async function setup(
  over: {
    refuse?: boolean;
    refuseOther?: string;
    folder?: string | undefined;
    tag?: string | undefined;
    vernaculars?: string[];
    noEngine?: boolean;
    /** The languages the session holds: PanGloss refuses a file for another with reason `language`. */
    held?: string[];
    /** A second grammar that is still loading: what it is sent, and the answers the test gives when it likes. */
    loading?: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[];
  } = {},
) {
  const engine =
    over.refuse || over.refuseOther
      ? new RefusingEngine({ known: [], analyses: {} })
      : new FakeEngine({
          known: [],
          analyses: {},
          ...(over.held ? { heldLanguages: over.held } : {}),
        });
  if (engine instanceof RefusingEngine && over.refuseOther) engine.bad = [over.refuseOther];
  await engine.loadProject("/p");
  const sent: string[] = [];
  const asked = over.loading;
  const slow = asked && {
    state: { kind: "loading" },
    textPolicy: (request: { document?: string }) =>
      new Promise<Result<TextPolicyOutcome>>((answer) => {
        asked.push({ ...(request.document && { document: request.document }), answer });
      }),
  };
  const deps = {
    workspaceFolder: () => ("folder" in over ? over.folder : root),
    defaultVernacular: () => ("tag" in over ? over.tag : "swh"),
    vernaculars: () => over.vernaculars ?? ["swh"],
    engineReady: (fn: () => void) => {
      h.ready = fn;
      return { dispose() {} };
    },
    loadedEngines: () => [
      ...(h.noneUp
        ? []
        : [
            {
              project: "/p",
              engine,
              vernacular: over.vernaculars ?? ["swh"],
              defaultTag: "swh" as string | undefined,
            },
          ]),
      ...(slow
        ? [
            {
              project: "/slow",
              engine: slow as never,
              vernacular: over.vernaculars ?? ["swh"],
              defaultTag: "swh" as string | undefined,
            },
          ]
        : []),
    ],
    engine: async () => {
      h.engineAsked++;
      return over.noEngine ? undefined : engine;
    },
    requestsFor: (tags: readonly string[], def: string | undefined) => {
      sent.push(`${tags.join(",")}|${def}`);
      return textPolicyRequests(root, tags, def, () => {});
    },
    log: () => {},
  };
  register({ subscriptions: [] } as never, deps);
  return { engine, sent };
}

/** A short pause, only before asserting that something did NOT happen. */
const settle = () => new Promise((r) => setTimeout(r, 80));
/** Polls until the condition holds, and throws if it never does. Long, for a loaded machine. */
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`still not true after ${ms} ms: ${cond}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** The picker, once the command has filled it and listens to it. */
async function opened(): Promise<Pick> {
  await until(() => (h.picks[0] as Pick | undefined)?.accept !== undefined);
  return h.picks[0] as Pick;
}
/** Does something to the picker and waits for it to be drawn again. */
async function redrawn(pick: Pick, act: () => void): Promise<void> {
  const before = pick.items;
  act();
  await until(() => pick.items !== before);
}

describe("Text Policy feature", () => {
  it("sends the files only for a change in the first folder's .pangloss", async () => {
    const { sent } = await setup();
    h.handlers.change?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await until(() => sent.length > 0);
    expect(sent).toEqual(["swh|swh"]);
    // Another folder, and a file nested deeper, are not what PanGloss holds.
    h.handlers.create?.({ fsPath: join(root, "other", ".pangloss", "text-policy.swh.toml") });
    h.handlers.delete?.({
      fsPath: join(tmpdir(), "elsewhere", ".pangloss", "text-policy.swh.toml"),
    });
    await settle();
    expect(sent).toHaveLength(1);
    h.handlers.delete?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await until(() => sent.length > 1);
    expect(sent).toHaveLength(2);
  });

  it("sends the files when the first folder's .pangloss folder comes or goes (#682)", async () => {
    const { sent } = await setup();
    mkdirSync(join(root, ".pangloss"));
    writeFileSync(
      textPolicyPath(root, "swh"),
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n',
    );
    h.folder.create?.({ fsPath: join(root, ".pangloss") });
    await until(() => sent.length === 1, 2_000);
    rmSync(join(root, ".pangloss"), { recursive: true });
    h.folder.delete?.({ fsPath: join(root, ".pangloss") });
    await until(() => sent.length === 2, 2_000);
    // A `.pangloss` deeper down is not what PanGloss holds.
    h.folder.create?.({ fsPath: join(root, "other", ".pangloss") });
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("sends a replaced .pangloss folder's file, and nothing for a change that leaves the files as sent (#682)", async () => {
    const { engine } = await setup();
    const documents = () =>
      engine.textPolicyCalls.flatMap((c) => (c as { document?: string }).document ?? []);
    const folder = { fsPath: join(root, ".pangloss") };
    const text = (rules: string) =>
      `format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[non_word_rules]\n${rules}\n`;
    mkdirSync(folder.fsPath);
    writeFileSync(textPolicyPath(root, "swh"), text("urls = true"));
    h.folder.create?.(folder);
    await until(() => documents().length === 1, 2_000);
    // Vern's own writes can raise a change of the folder: the policy files are as sent, so nothing goes out.
    writeFileSync(join(folder.fsPath, "roots.swh.json"), "{}");
    h.folder.change?.(folder);
    await settle();
    expect(documents()).toHaveLength(1);
    // Another folder renamed into its place raises only a change.
    writeFileSync(textPolicyPath(root, "swh"), text("emails = true"));
    h.folder.change?.(folder);
    await until(() => documents().length === 2, 2_000);
    expect(documents()[1]).toBe(text("emails = true"));
  });

  it("sends the old file when a folder is swapped back after a missed event and a grammar load (#697)", async () => {
    const { engine } = await setup();
    const documents = () =>
      engine.textPolicyCalls.flatMap((c) => (c as { document?: string }).document ?? []);
    const folder = { fsPath: join(root, ".pangloss") };
    const text = (rules: string) =>
      `format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[non_word_rules]\n${rules}\n`;
    mkdirSync(folder.fsPath);
    writeFileSync(textPolicyPath(root, "swh"), text("urls = true"));
    h.folder.create?.(folder);
    await until(() => documents().length === 1, 2_000);
    // File changed to emails without a watcher event, then a grammar loaded it.
    writeFileSync(textPolicyPath(root, "swh"), text("emails = true"));
    h.ready();
    await until(() => documents().length === 2, 2_000);
    // Folder swapped back to urls: matches what watchPangloss last saw, but not what PanGloss holds.
    writeFileSync(textPolicyPath(root, "swh"), text("urls = true"));
    h.folder.change?.(folder);
    await until(() => documents().length === 3, 2_000);
    expect(documents()[2]).toBe(text("urls = true"));
  });

  it("sends again when the .pangloss folder is deleted after a file arrived with no event (#697)", async () => {
    const { engine } = await setup();
    const folder = { fsPath: join(root, ".pangloss") };
    mkdirSync(folder.fsPath);
    writeFileSync(
      textPolicyPath(root, "swh"),
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n',
    );
    // Grammar starts and loads the file without any watcher event having announced it.
    h.ready();
    await until(() => engine.textPolicyCalls.length === 1, 2_000);
    rmSync(folder.fsPath, { recursive: true });
    h.folder.delete?.(folder);
    await until(() => engine.textPolicyCalls.length === 2, 2_000);
    expect(engine.textPolicyCalls[1]).toEqual({ mode: "clear" });
  });

  it("ignores a change when no folder is open", async () => {
    const { sent } = await setup({ folder: undefined });
    h.handlers.change?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await settle();
    expect(sent).toEqual([]);
  });

  it("asks for a folder and for a project before showing anything", async () => {
    await setup({ folder: undefined });
    await h.command?.();
    expect(h.warnings[0]).toContain("Open the folder");
    expect(h.picks).toHaveLength(0);
    await setup({ tag: undefined });
    await h.command?.();
    expect(h.warnings[1]).toContain("choose a FieldWorks project");
    expect(h.picks).toHaveLength(0);
  });

  it("shows a title, a summary and a row per switch, with a discard button only on a workspace value", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    expect(pick.title).toBe("Vern: Text Policy");
    expect(pick.placeholder).toContain("Text policy for swh");
    const rules = pick.items.filter((i) => i.key);
    expect(rules).toHaveLength(11);
    expect(rules.every((r) => (r.buttons ?? []).length === 0)).toBe(true);
    pick.hide();
    await shown;
  });

  it("turns a switch on by writing only that key, shows PanGloss's answer, and discards it with the button", async () => {
    const { engine } = await setup();
    const shown = h.command?.();
    const pick = await opened();
    const urls = pick.items.find((i) => i.key === "urls") as Item;
    expect(urls.on).toBe(false);
    pick.selectedItems = [urls];
    pick.accept();
    const path = textPolicyPath(root, "swh");
    await until(() => existsSync(path) && (pick.items.find((i) => i.key === "urls")?.on ?? false));
    expect(readFileSync(path, "utf8")).toContain("urls = true");
    const after = pick.items.find((i) => i.key === "urls") as Item;
    expect(after.on).toBe(true);
    expect(after.buttons).toHaveLength(1);
    expect(pick.placeholder).toContain("is in force");
    // The picker's own write also reached the engine (the watcher need not fire for it).
    expect(engine.textPolicyCalls.length).toBeGreaterThan(0);
    // Toggling again turns it off; the discard button drops the key and removes the empty file.
    pick.selectedItems = [after];
    pick.accept();
    await until(() => !(pick.items.find((i) => i.key === "urls")?.on ?? true));
    expect(readFileSync(path, "utf8")).toContain("urls = false");
    pick.button({ item: pick.items.find((i) => i.key === "urls") as Item });
    await until(() => pick.items.find((i) => i.key === "urls")?.buttons?.length === 0);
    expect(existsSync(path)).toBe(false);
    expect((pick.items.find((i) => i.key === "urls") as Item).buttons).toHaveLength(0);
    pick.hide();
    await shown;
  });

  const busy = (pick: Pick) => (pick as unknown as { busy: boolean }).busy;
  const toggle = async (pick: Pick, on: boolean) => {
    pick.selectedItems = [pick.items.find((i) => i.key === "urls") as Item];
    pick.accept();
    await until(() => !busy(pick) && pick.items.find((i) => i.key === "urls")?.on === on, 2_000);
  };
  const taken: Result<TextPolicyOutcome> = {
    ok: true,
    value: { changed: false } as TextPolicyOutcome,
  };
  const refusal: Result<TextPolicyOutcome> = {
    ok: false,
    error: { code: "bad_request", message: "no such switch" },
  };

  it("does not wait for a grammar that is still loading after a choice (#601)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    const { engine } = await setup({ loading });
    const shown = h.command?.();
    const pick = await opened();
    await toggle(pick, true);
    expect(engine.textPolicyCalls.some((c) => c.mode === "set")).toBe(true);
    // The loading one was sent the policy all the same.
    expect(loading[0]?.document).toContain("urls = true");
    pick.hide();
    await shown;
  });

  /** Runs the command with a joiner to add, and waits until its own picker listens: the value is written by then. */
  const addJoiner = async (value: string) => {
    const run = h.command as unknown as (arg: object) => Promise<void>;
    const opened = h.picks.length;
    void run({ add: { list: "joiners", value } });
    await until(() => (h.picks[opened] as Pick | undefined)?.accept !== undefined, 2_000);
  };

  it("puts the file back when a grammar refuses it once it has loaded (#601)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading });
    const path = textPolicyPath(root, "swh");
    await addJoiner("'");
    await until(() => loading.length === 1 && existsSync(path), 2_000);
    loading[0]?.answer(refusal);
    // As syncTextPolicy does when no file was taken: a clear, which the serve answers.
    await until(() => loading.length > 1, 2_000);
    loading[1]?.answer(taken);
    await until(() => h.warnings.length > 0 && !existsSync(path), 2_000);
    expect(h.warnings[0]).toContain("did not take that change: no such switch");
  });

  /** Answers everything the loading grammar was or will be sent (it refuses the apostrophe joiner), until `done`. */
  const finishLoading = async (
    loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[],
    done: () => boolean,
  ) => {
    let next = 0;
    const answerAll = () => {
      for (; next < loading.length; next++) {
        const bad = loading[next]?.document?.includes(`"'"`);
        loading[next]?.answer(bad ? refusal : taken);
      }
    };
    await until(() => {
      answerAll();
      return done();
    }, 2_000);
    // And once more, so that a second warning would be seen.
    await settle();
    answerAll();
    await settle();
  };

  const laterChoices: [string, () => Promise<void>, number][] = [
    ["a list edit", () => addJoiner("="), 2],
    [
      "a rule switch",
      async () => {
        (h.picks.at(-1) as Pick).hide();
        const opened = h.picks.length;
        const shown = h.command?.();
        await until(() => (h.picks.at(opened) as Pick | undefined)?.accept !== undefined, 2_000);
        const pick = h.picks.at(-1) as Pick;
        await until(() => pick.items.some((i) => i.key === "urls"), 2_000);
        await toggle(pick, true);
        pick.hide();
        await shown;
      },
      2,
    ],
    [
      "a change in another language",
      async () => {
        h.languageAnswer = "ngq";
        await addJoiner("=");
      },
      1,
    ],
  ];
  it.each(laterChoices)(
    "undoes a change refused late after %s was made (#601)",
    async (_name, later, undone) => {
      const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
      await setup({ loading, vernaculars: ["swh", "ngq"] });
      h.languageAnswer = "swh";
      const path = textPolicyPath(root, "swh");
      await addJoiner("'");
      await until(() => loading.length === 1, 2_000);
      await later();
      await finishLoading(loading, () => !existsSync(path) && h.warnings.length > 0);
      expect(h.warnings).toHaveLength(1);
      expect(h.warnings[0]).toContain("no such switch");
      expect(h.warnings[0]).toContain(
        undone === 1 ? "did not take that change" : `undid your last ${undone} changes`,
      );
      expect(existsSync(textPolicyPath(root, "ngq"))).toBe(h.languageAnswer === "ngq");
    },
  );

  it("does not call a late refusal of a text Vern has since replaced another file (#559)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading });
    const path = textPolicyPath(root, "swh");
    await addJoiner("'");
    await until(() => loading.length === 1);
    const pick = h.picks.at(-1) as Pick;
    pick.selectedItems = [pick.items.find((i) => i.key === "urls") as Item];
    pick.accept();
    // The grammar answers for the first text while the second choice is still writing the file: only promises are
    // waited for here, so the write, which waits for the disk, cannot finish in between.
    loading[0]?.answer(refusal);
    // Refused, the grammar is sent a `clear` (not yet the second text). Turns are counted: a timer would let the write
    // finish, and a loop with no bound would hang the run, as no test timeout can fire among promises alone.
    for (let turn = 0; turn < 1000 && loading.length < 2; turn++) await Promise.resolve();
    expect(loading, "the grammar was not sent a clear after its refusal").toHaveLength(2);
    loading[1]?.answer(taken);
    await finishLoading(loading, () => !existsSync(path) && h.warnings.length > 0);
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain("undid your last 2 changes");
  });

  it("does not call a late refusal another file when a hand edit lies between two choices (#656)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading });
    const path = textPolicyPath(root, "swh");
    await addJoiner("'");
    await until(() => loading.length === 1);
    writeFileSync(
      path,
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[non_word_rules]\nemails = true\n',
    );
    const pick = h.picks.at(-1) as Pick;
    pick.selectedItems = [pick.items.find((i) => i.key === "urls") as Item];
    pick.accept();
    // As above: the first text is refused while the second choice is still writing on top of the hand edit.
    loading[0]?.answer(refusal);
    for (let turn = 0; turn < 1000 && loading.length < 2; turn++) await Promise.resolve();
    expect(loading, "the grammar was not sent a clear after its refusal").toHaveLength(2);
    loading[1]?.answer(taken);
    await finishLoading(loading, () => loading.length >= 3);
    expect(h.warnings).toEqual([]);
    expect(readFileSync(path, "utf8")).toContain("emails = true");
    expect(readFileSync(path, "utf8")).toContain("urls = true");
  });

  it("warns about a replaced text that is put back and refused (#656)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading, vernaculars: ["swh", "ngq"] });
    h.languageAnswer = "swh";
    const path = textPolicyPath(root, "swh");
    await addJoiner("'");
    await until(() => loading.length === 1);
    const replaced = readFileSync(path, "utf8");
    await addJoiner("=");
    await finishLoading(loading, () => !existsSync(path) && h.warnings.length > 0);
    expect(h.warnings).toHaveLength(1);
    writeFileSync(path, replaced);
    h.languageAnswer = "ngq";
    await addJoiner("=");
    await finishLoading(loading, () => h.warnings.length > 1);
    expect(h.warnings[1]).toContain("did not take .pangloss/text-policy.swh.toml: no such switch");
  });

  it("does not start a grammar for a refusal that comes after the picker closed (#601)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    const { engine } = await setup({ loading });
    await addJoiner("'");
    (h.picks.at(-1) as Pick).hide();
    const gets = () => engine.textPolicyCalls.filter((c) => Object.keys(c).length === 0).length;
    const before = gets();
    loading[0]?.answer(refusal);
    await until(() => loading.length > 1, 2_000);
    loading[1]?.answer(taken);
    await until(() => h.warnings.length > 0, 2_000);
    await settle();
    expect(gets()).toBe(before);
  });

  it("asks no language question when the project has one vernacular language", async () => {
    await setup({ vernaculars: ["swh"] });
    const shown = h.command?.();
    await opened();
    expect(h.languageAsked).toHaveLength(0);
    expect((h.picks[0] as Pick).placeholder).toContain("Text policy for swh");
    (h.picks[0] as Pick).hide();
    await shown;
  });

  it("asks which language when there are two, and writes only that language's file", async () => {
    const { engine } = await setup({ vernaculars: ["swh", "ngq"] });
    h.languageAnswer = "ngq";
    const swhFile = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const swhText =
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[non_word_rules]\nemails = true\n';
    writeFileSync(swhFile, swhText);
    const shown = h.command?.();
    const pick = await opened();
    expect(h.languageAsked).toHaveLength(1);
    const asked = h.languageAsked[0] as { items: { label: string; description: string }[] };
    expect(asked.items.map((i) => i.label)).toEqual(["swh", "ngq"]);
    expect(asked.items[0]?.description).toContain("default");
    expect(pick.placeholder).toContain("Text policy for ngq");
    expect(pick.placeholder).toContain("no file yet");
    expect(pick.items.find((i) => i.key === "urls")?.description).toBe("not set in this file");
    expect(h.engineAsked).toBe(0);
    const urls = pick.items.find((i) => i.key === "urls") as Item;
    pick.selectedItems = [urls];
    pick.accept();
    const path = textPolicyPath(root, "ngq");
    await until(() => existsSync(path) && (pick.items.find((i) => i.key === "urls")?.on ?? false));
    expect(readFileSync(path, "utf8")).toContain('language = "ngq"');
    expect(readFileSync(path, "utf8")).toContain("urls = true");
    // The other language's file is byte-unchanged, and the engine's own policy was not touched by this write.
    expect(readFileSync(swhFile, "utf8")).toBe(swhText);
    const held = await engine.textPolicy({});
    expect(held.ok && held.value.policy.nonWordRules.urls).toBe(false);
    expect(held.ok && held.value.policy.nonWordRules.emails).toBe(true);
    const after = pick.items.find((i) => i.key === "urls") as Item;
    expect(after.buttons).toHaveLength(1);
    expect(pick.placeholder).toContain(".pangloss/text-policy.ngq.toml");
    // The open row is for the chosen language, and the engine's own (swh) policy was not changed by this switch.
    expect(pick.items.some((i) => i.label.includes("text-policy.ngq.toml"))).toBe(true);
    pick.hide();
    await shown;
  });

  it("works for a non-default language with no engine, and shows a file it cannot read as a warning", async () => {
    await setup({ vernaculars: ["swh", "ngq"], noEngine: true });
    h.languageAnswer = "ngq";
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(textPolicyPath(root, "ngq"), "this is = not [valid");
    const shown = h.command?.();
    const pick = await opened();
    expect(h.engineAsked).toBe(0);
    expect(pick.placeholder).toContain("cannot be read");
    expect(pick.items.filter((i) => i.key)).toHaveLength(0);
    expect(pick.items[0]?.label).toContain("warning");
    expect(pick.items[0]?.label).toContain("text-policy.ngq.toml");
    pick.hide();
    await shown;
  });

  it("does nothing when the language question is dismissed, and the default language keeps the engine's answer", async () => {
    await setup({ vernaculars: ["swh", "ngq"] });
    h.languageAnswer = undefined;
    await h.command?.();
    expect(h.picks).toHaveLength(0);
    h.languageAnswer = "swh";
    const shown = h.command?.();
    await opened();
    expect((h.picks[0] as Pick).placeholder).toContain("no workspace file (PanGloss's defaults)");
    (h.picks[0] as Pick).hide();
    await shown;
  });

  it("opens the file when it exists and says so when it does not", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    const open = pick.items.find((i) => i.open && i.label.includes("Open .pangloss")) as Item;
    h.statOk = false;
    pick.selectedItems = [open];
    pick.accept();
    await until(() => h.infos.length > 0);
    expect(h.infos[0]).toContain("no .pangloss/text-policy.swh.toml yet");
    expect(h.shown).toEqual([]);
    h.statOk = true;
    pick.accept();
    await until(() => h.shown.length > 0);
    expect(h.shown).toEqual([textPolicyPath(root, "swh")]);
    pick.hide();
    await shown;
  });

  it("warns instead of writing when the file cannot be rewritten safely", async () => {
    await setup();
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(textPolicyPath(root, "swh"), "this is not toml = =");
    const shown = h.command?.();
    const pick = await opened();
    pick.selectedItems = [pick.items.find((i) => i.key === "urls") as Item];
    pick.accept();
    await until(() => h.warnings.length > 0);
    expect(h.warnings[0]).toContain("Fix .pangloss/text-policy.swh.toml");
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toBe("this is not toml = =");
    pick.hide();
    await shown;
  });

  /** Opens the list's menu from the settings, as Enter on its row does. */
  async function openList(pick: Pick, list: string): Promise<void> {
    pick.selectedItems = [pick.items.find((i) => i.list === list) as Item];
    await redrawn(pick, () => pick.accept());
  }
  async function choose(pick: Pick, match: (i: Item) => boolean): Promise<void> {
    const item = pick.items.find(match);
    expect(item, JSON.stringify(pick.items.map((i) => i.label))).toBeDefined();
    pick.selectedItems = [item as Item];
    await redrawn(pick, () => pick.accept());
  }
  /** Types an answer into the picker's own text box and presses Enter. */
  async function answer(pick: Pick, text: string): Promise<void> {
    pick.value = text;
    pick.change();
    await choose(pick, (i) => i.use === true);
  }

  it("shows the three lists as rows to edit, and no longer as read-only rows", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    const lists = pick.items.filter((i) => i.list);
    expect(lists.map((i) => i.list)).toEqual(["joiners", "equivalences", "contactLanguages"]);
    expect(lists[0]?.description).toBe("none · from PanGloss's default");
    expect(lists[1]?.description).toBe("0 rules · from PanGloss's default");
    expect(pick.items.some((i) => i.label === "Word-joining characters")).toBe(false);
    pick.hide();
    await shown;
  });

  it("adds a joiner as a sparse add delta and shows what PanGloss holds after it", async () => {
    const { engine } = await setup();
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "joiners");
    expect(pick.title).toBe("Vern: Text Policy · Word-joining characters");
    await choose(pick, (i) => i.menu?.action === "add");
    expect(pick.placeholder).toContain("stays inside a word");
    await answer(pick, "'");
    const path = textPolicyPath(root, "swh");
    await until(() => existsSync(path));
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation.joiners]\nadd = ["\'"]\n',
    );
    // The file was handed to the engine, and the menu shows the file's own addition as a row to take back.
    expect(engine.textPolicyCalls.some((c) => (c as { mode?: string }).mode === "set")).toBe(true);
    expect(pick.items.some((i) => i.menu?.action === "edit")).toBe(true);
    pick.hide();
    await shown;
  });

  it("takes back an added joiner and a whole delta, and removes the file when nothing is left", async () => {
    await setup({ vernaculars: ["swh", "ngq"] });
    h.languageAnswer = "ngq";
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "joiners");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "'");
    const path = textPolicyPath(root, "ngq");
    await until(() => existsSync(path));
    await choose(pick, (i) => i.menu?.action === "drop");
    await answer(pick, "-");
    await until(() => readFileSync(path, "utf8").includes("remove"));
    expect(readFileSync(path, "utf8")).toContain('add = ["\'"]\nremove = ["-"]');
    // The file's own addition is a row; picking it takes it back. The removal is a row; picking it puts it back.
    await choose(pick, (i) => i.label === "$(close) '");
    await until(() => !readFileSync(path, "utf8").includes("add ="));
    expect(readFileSync(path, "utf8")).toContain('remove = ["-"]');
    await choose(pick, (i) => i.label === "$(circle-slash) -");
    await until(() => !existsSync(path));
    expect(existsSync(path)).toBe(false);
    pick.hide();
    await shown;
  });

  it("adds an equivalent spelling with a note, one answer at a time", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "equivalences");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "saltillo");
    await answer(pick, "ʼ");
    await answer(pick, "'");
    // The note may be left empty: the row says so.
    expect(pick.items.some((i) => i.use && i.label.includes("empty"))).toBe(true);
    await answer(pick, "epenthetic glottal");
    const path = textPolicyPath(root, "swh");
    await until(() => existsSync(path));
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "\'", note = "epenthetic glottal" },\n]\n',
    );
    pick.hide();
    await shown;
  });

  it("goes back from a prompt and from a list without writing", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "contactLanguages");
    await choose(pick, (i) => i.menu?.action === "add");
    await choose(pick, (i) => i.back === true);
    expect(pick.title).toContain("Other languages mixed in");
    await choose(pick, (i) => i.menu?.action === "back");
    expect(pick.title).toBe("Vern: Text Policy");
    expect(existsSync(textPolicyPath(root, "swh"))).toBe(false);
    pick.hide();
    await shown;
  });

  it("shows PanGloss's refusal in its own words and leaves the file as it was", async () => {
    await setup({ refuse: true });
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "joiners");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "'");
    await until(() => h.warnings.length > 0);
    expect(h.warnings[0]).toContain("PanGloss did not take that change");
    expect(h.warnings[0]).toContain("segmentation.joiners: duplicate entry at 6:1");
    expect(h.warnings[0]).toContain("The file is unchanged");
    expect(existsSync(textPolicyPath(root, "swh"))).toBe(false);
    pick.hide();
    await shown;
  });

  it("restores a hand-written file when PanGloss refuses an edit to it", async () => {
    await setup({ refuse: true });
    const path = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const text =
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[non_word_rules]\nurls = true # mine\n';
    writeFileSync(path, text);
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "joiners");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "'");
    await until(() => h.warnings.length > 0);
    expect(readFileSync(path, "utf8")).toBe(text);
    pick.hide();
    await shown;
  });

  it("does not edit a list written in an uneditable form, and says where to change it", async () => {
    await setup();
    const path = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const text =
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation]\njoiners = { add = ["\'"] }\n';
    writeFileSync(path, text);
    const shown = h.command?.();
    const pick = await opened();
    const row = pick.items.find((i) => i.list === "joiners") as Item;
    expect(row.description).toContain("written by hand");
    pick.selectedItems = [row];
    pick.accept();
    await until(() => h.infos.length > 0);
    expect(h.infos[0]).toContain("written by hand");
    expect(pick.title).toBe("Vern: Text Policy");
    expect(readFileSync(path, "utf8")).toBe(text);
    pick.hide();
    await shown;
  });

  it("edits a hand-written full-array list in place and keeps full-array form (#553)", async () => {
    await setup();
    const path = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(
      path,
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation]\njoiners = ["\'"]\n',
    );
    const shown = h.command?.();
    const pick = await opened();
    const row = pick.items.find((i) => i.list === "joiners") as Item;
    expect(row.description).toContain("full list");
    await openList(pick, "joiners");
    expect(pick.placeholder).toContain("full list (replaces the pack's list)");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "-");
    await until(() => readFileSync(path, "utf8").includes('joiners = ["\'", "-"]'));
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation]\njoiners = ["\'", "-"]\n',
    );
    pick.hide();
    await shown;
  });

  it("reorders contact_languages.ordered with Move Down button, preserving full-array form (#551, #553)", async () => {
    await setup({ vernaculars: ["swh", "ngq"] });
    h.languageAnswer = "ngq";
    const path = textPolicyPath(root, "ngq");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(
      path,
      'format = "pangloss-text-policy/v1"\nlanguage = "ngq"\n\n[contact_languages]\nordered = ["en", "ta"]\n',
    );
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "contactLanguages");
    expect(pick.placeholder).toContain("full list (replaces the pack's list)");
    expect(pick.placeholder).toContain("arrows to reorder");
    const enRow = pick.items.find((i) => i.label === "$(close) en") as Item;
    const downBtn = enRow.buttons?.[0];
    expect(downBtn).toBeDefined();
    await redrawn(pick, () => pick.button({ item: enRow, button: downBtn }));
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "ngq"\n\n[contact_languages]\nordered = ["ta", "en"]\n',
    );
    pick.hide();
    await shown;
  });

  it("edits an equivalent spelling in place with pre-populated to and note in one write (#552)", async () => {
    await setup({ vernaculars: ["swh", "ngq"] });
    h.languageAnswer = "ngq";
    const path = textPolicyPath(root, "ngq");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(
      path,
      'format = "pangloss-text-policy/v1"\nlanguage = "ngq"\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "\'", note = "glottal" },\n]\n',
    );
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "equivalences");
    const ruleRow = pick.items.find((i) => i.label.includes("saltillo")) as Item;
    const editBtn = ruleRow.buttons?.[0];
    expect(editBtn).toBeDefined();
    await redrawn(pick, () => pick.button({ item: ruleRow, button: editBtn }));
    expect(pick.value).toBe("'");
    await answer(pick, "ʔ");
    expect(pick.value).toBe("glottal");
    await answer(pick, "stop");
    await until(() => readFileSync(path, "utf8").includes('to = "ʔ"'));
    expect(pick.value).toBe("");
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "ngq"\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "ʔ", note = "stop" },\n]\n',
    );
    pick.hide();
    await shown;
  });

  it("the command's add argument writes the value as the prompt does", async () => {
    await setup();
    const shown = (h.command as (a?: unknown) => Promise<void>)?.({
      add: { list: "joiners", value: "'" },
    });
    await opened();
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toContain('add = ["\'"]');
    (h.picks[0] as Pick).hide();
    await shown;
  });

  it("leaves a valid edit alone when only another language's file is refused, and says so", async () => {
    h.languageAnswer = "swh";
    await setup({ vernaculars: ["swh", "bad"], refuseOther: 'language = "bad"' });
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(
      textPolicyPath(root, "bad"),
      'format = "pangloss-text-policy/v1"\nlanguage = "bad"\n',
    );
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "contactLanguages");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "en");
    await until(() => h.warnings.length > 0);
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toContain('add = ["en"]');
    expect(h.warnings.join("\n")).toContain("did not take .pangloss/text-policy.bad.toml: ");
    expect(h.warnings.join("\n")).toContain("the other file is broken");
    expect(h.warnings.join("\n")).not.toContain("did not take that change");
    pick.hide();
    await shown;
  });

  it("does not overwrite a file that changed while PanGloss was asked", async () => {
    const { engine } = await setup({ refuse: true });
    (engine as RefusingEngine).hook = (document) =>
      writeFileSync(textPolicyPath(root, "swh"), `${document}# edited by hand\n`);
    const shown = h.command?.();
    const pick = await opened();
    await openList(pick, "joiners");
    await choose(pick, (i) => i.menu?.action === "add");
    await answer(pick, "'");
    await until(() => h.warnings.length > 0);
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toContain("# edited by hand");
    expect(h.warnings[0]).toContain("duplicate entry at 6:1");
    expect(h.warnings[0]).toContain("changed meanwhile");
    expect(h.warnings[0]).not.toContain("The file is unchanged");
    pick.hide();
    await shown;
  });

  it("writes two quick accepts one after the other, so neither change is lost", async () => {
    await setup();
    const shown = h.command?.();
    const pick = await opened();
    const urls = pick.items.find((i) => i.key === "urls") as Item;
    const emails = pick.items.find((i) => i.key === "emails") as Item;
    pick.selectedItems = [urls];
    pick.accept();
    pick.selectedItems = [emails];
    pick.accept();
    const path = textPolicyPath(root, "swh");
    const has = (line: string) => existsSync(path) && readFileSync(path, "utf8").includes(line);
    await until(() => has("urls = true") && has("emails = true"));
    const text = readFileSync(path, "utf8");
    expect(text).toContain("urls = true");
    expect(text).toContain("emails = true");
    pick.hide();
    await shown;
  });

  it("adds a rule with a note through the command argument, and lets PanGloss refuse a duplicate id", async () => {
    await setup();
    const rule = { id: "saltillo", from: "ʼ", to: "'", note: "glottal" };
    const shown = (h.command as (a?: unknown) => Promise<void>)?.({
      add: [{ list: "joiners", value: "'" }, { rule }],
    });
    await opened();
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation.joiners]\nadd = ["\'"]\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "\'", note = "glottal" },\n]\n',
    );
    // The row of the list added to last is the highlighted one, so a picture shows the lists.
    const pick = h.picks[0] as Pick & { activeItems: Item[] };
    expect(pick.activeItems[0]?.list).toBe("equivalences");
    pick.hide();
    await shown;
  });

  const file = (tag: string) => textPolicyPath(root, tag);
  /** A person, a pull or an undo writes the file; the watcher reports it (an atomic save reports twice). */
  const save = (tag: string, text: string) => {
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(file(tag), text);
    h.handlers.create?.({ fsPath: file(tag) });
    h.handlers.change?.({ fsPath: file(tag) });
  };
  const policy = (language: string, rest = "") =>
    `format = "pangloss-text-policy/v1"\nlanguage = "${language}"\n${rest}`;
  const broken = policy("swh", '\n[segmentation.joiners]\nadd = ["\'"]\n');

  it("warns once for a hand edit PanGloss refuses, however often the watcher reports it, and leaves the file (#660)", async () => {
    await setup({ refuse: true });
    save("swh", broken);
    await until(() => h.warnings.length > 0, 2_000);
    save("swh", broken);
    await settle();
    expect(h.warnings).toEqual([
      "Vern: PanGloss did not take .pangloss/text-policy.swh.toml: segmentation.joiners: duplicate entry at 6:1",
    ]);
    expect(readFileSync(file("swh"), "utf8")).toBe(broken);
  });

  it("warns again when a refused text is fixed and then put back (#660)", async () => {
    const { engine } = await setup({ refuse: true });
    save("swh", broken);
    await until(() => h.warnings.length === 1, 2_000);
    save("swh", policy("swh"));
    await until(
      () => engine.textPolicyCalls.some((c) => (c as { document?: string }).document !== undefined),
      2_000,
    );
    await settle();
    save("swh", broken);
    await until(() => h.warnings.length === 2, 2_000);
  });

  /** The loading grammar answers all it is asked, until it is asked no more: it refuses each document. */
  const load = async (
    asked: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[],
  ) => {
    for (let i = 0; i < asked.length; i++) {
      asked[i]?.answer(asked[i]?.document === undefined ? taken : refusal);
      await settle();
    }
  };

  it("warns once when a second grammar refuses the same text after it has loaded (#660)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ refuse: true, loading });
    save("swh", broken);
    await until(() => h.warnings.length > 0 && loading.length > 0, 2_000);
    await load(loading);
    expect(h.warnings).toHaveLength(1);
  });

  it("does not warn twice when the watcher reports the picker's own refused write (#660)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading });
    await addJoiner("'");
    await until(() => loading.length === 1 && existsSync(file("swh")), 2_000);
    h.handlers.create?.({ fsPath: file("swh") });
    await load(loading);
    h.handlers.delete?.({ fsPath: file("swh") });
    await settle();
    await load(loading);
    expect(h.warnings).toEqual([expect.stringContaining("did not take that change")]);
    expect(existsSync(file("swh"))).toBe(false);
  });

  it("is silent about another vernacular's file that waits for its own session, but not about the default one's wrong language (#660)", async () => {
    await setup({ vernaculars: ["swh", "ngq"], held: ["swh"] });
    save("ngq", policy("ngq"));
    await settle();
    expect(h.warnings).toEqual([]);
    save("swh", policy("sw"));
    await until(() => h.warnings.length > 0, 2_000);
    await settle();
    expect(h.warnings).toEqual([
      'Vern: PanGloss did not take .pangloss/text-policy.swh.toml: the text policy is for "sw", not this session\'s language',
    ]);
  });

  it("says nothing when the send failed because serve is down, and warns when PanGloss then refuses that text (#660)", async () => {
    const { engine, sent } = await setup({ refuse: true });
    const refusing = engine as RefusingEngine;
    refusing.down = { code: "crashed", message: "pangloss serve exited (code 137)" };
    save("swh", broken);
    await until(() => sent.length > 0, 2_000);
    await settle();
    expect(h.warnings).toEqual([]);
    refusing.down = undefined;
    save("swh", broken);
    await until(() => h.warnings.length > 0, 2_000);
    expect(h.warnings[0]).toContain("segmentation.joiners");
  });

  /** A file written while nothing watched it: before the window opened, or while VS Code was closed. */
  const onDisk = (tag: string, text: string) => {
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(file(tag), text);
  };

  it("warns for a file already wrong when a grammar starts, once over its restarts (#674)", async () => {
    await setup({ refuse: true });
    onDisk("swh", broken);
    h.ready();
    await until(() => h.warnings.length > 0, 2_000);
    h.ready();
    await settle();
    // PanGloss stopped, and a change seen meanwhile: the same text is still not news when it is back.
    h.noneUp = true;
    h.handlers.change?.({ fsPath: file("swh") });
    await settle();
    h.noneUp = false;
    h.ready();
    await settle();
    expect(h.warnings).toEqual([
      "Vern: PanGloss did not take .pangloss/text-policy.swh.toml: segmentation.joiners: duplicate entry at 6:1",
    ]);
    expect(readFileSync(file("swh"), "utf8")).toBe(broken);
  });

  it("sends nothing when a grammar starts in a folder with no text policy file (#674)", async () => {
    const { engine } = await setup();
    h.ready();
    await settle();
    expect(engine.textPolicyCalls).toEqual([]);
  });

  it("keeps the picker's change to another language's file that PanGloss holds no session for (#673)", async () => {
    await setup({ vernaculars: ["swh", "ngq"], held: ["swh"] });
    h.languageAnswer = "ngq";
    const shown = h.command?.();
    const pick = await opened();
    await toggle(pick, true);
    await settle();
    expect(readFileSync(file("ngq"), "utf8")).toContain("urls = true");
    expect(h.warnings).toEqual([]);
    expect(pick.placeholder).toContain("applies the file once it has a session for ngq");
    pick.hide();
    await shown;
  });

  it("does not report another language's file on a choice for the default language (#673)", async () => {
    await setup({ vernaculars: ["swh", "ngq"], held: ["swh"] });
    onDisk("ngq", policy("ngq"));
    h.languageAnswer = "swh";
    const shown = h.command?.();
    const pick = await opened();
    await toggle(pick, true);
    await settle();
    expect(h.warnings).toEqual([]);
    pick.hide();
    await shown;
  });

  it("keeps another language's change when the grammar refuses it only once it has loaded (#673)", async () => {
    const loading: { document?: string; answer(r: Result<TextPolicyOutcome>): void }[] = [];
    await setup({ loading, vernaculars: ["swh", "ngq"], held: ["swh"] });
    h.languageAnswer = "ngq";
    await addJoiner("'");
    await until(() => loading.length === 1, 2_000);
    loading[0]?.answer({
      ok: false,
      error: { code: "bad_request", message: "another language", reason: "language" },
    });
    await until(() => loading.length > 1, 2_000);
    loading[1]?.answer(taken);
    await settle();
    expect(h.warnings).toEqual([]);
    expect(existsSync(file("ngq"))).toBe(true);
  });
});
