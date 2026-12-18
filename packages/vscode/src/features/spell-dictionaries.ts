import { readFile } from "node:fs/promises";
import { DictionaryDownloadError } from "@vern/engine";
import * as vscode from "vscode";
import { SpellDictionaries } from "../spell-dictionaries.ts";

export interface SpellDictionariesFeature {
  readonly dictionaries: SpellDictionaries;
  /** First need of a pinned dictionary for a language with no grammar: the licence prompt, once per language. */
  offer(tag: string): boolean;
}

const DOWNLOAD = "vern.spell.downloadDictionary";
const ADD = "vern.spell.addDictionary";
const DECLINED_KEY = "vern.spell.declinedDictionaries";
const MAX_BYTES = 64 * 1024 * 1024;

/** Downloads in the extension host (Node fetch); stops reading once the body passes `maxBytes` (the pinned size). */
async function fetchBytes(url: string, maxBytes: number): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new DictionaryDownloadError(`${url}: HTTP ${r.status}`);
  const declared = Number(r.headers.get("content-length"));
  if (declared > maxBytes) throw new DictionaryDownloadError(`${url}: larger than the pinned size`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (!r.body) throw new DictionaryDownloadError(`${url}: no body`);
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    total += c.length;
    if (total > maxBytes) throw new DictionaryDownloadError(`${url}: larger than the pinned size`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/**
 * "Vern: Download spelling dictionary..." (shows the licence and asks first; the pinned sha256 is checked) and
 * "Vern: Add spelling dictionary files..." (the user's own .aff/.dic). Packs go to the extension's global storage and
 * are never bundled. `onChange` runs after either: the caller restarts the servers so they are handed the packs.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { log(line: string): void; onChange(): void },
): SpellDictionariesFeature {
  const UNSET = Symbol();
  let cachedSources: unknown = UNSET;
  const readSources = (): unknown => {
    if (cachedSources === UNSET) {
      cachedSources = vscode.workspace.getConfiguration("vern.spell").get("sources");
    }
    return cachedSources;
  };
  const dictionaries = new SpellDictionaries({
    storageDir: context.globalStorageUri.fsPath,
    setting: readSources,
    declined: {
      get: () => context.globalState.get<string[]>(DECLINED_KEY) ?? [],
      set: (tags) => context.globalState.update(DECLINED_KEY, [...tags]),
    },
  });

  /** An automatic offer: the licence first, then download; no `vern.spell.sources` entry is written. */
  function offer(tag: string): boolean {
    return dictionaries.offer(tag, {
      ask: async (notice) => {
        const yes = "Download";
        const no = "Don't download";
        const answer = await vscode.window.showInformationMessage(
          `Vern: no grammar covers this text's language. ${notice}`,
          yes,
          no,
        );
        return answer === yes ? "yes" : answer === no ? "no" : undefined;
      },
      install: async (entry) => {
        try {
          await dictionaries.download(entry, fetchBytes);
          dictionaries.accepted(entry.tag);
          deps.log(`Vern spell: installed the ${entry.tag} dictionary (${entry.licence}).`);
          deps.onChange();
        } catch (e) {
          deps.log(`Vern spell: dictionary download failed: ${(e as Error).message}`);
          throw e;
        }
      },
      note: (line) => deps.log(line),
    });
  }

  async function setSource(tag: string): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("vern.spell");
    const cur = cfg.get<Record<string, string>>("sources") ?? {};
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await cfg.update("sources", { ...cur, [tag]: "dictionary" }, target);
    cachedSources = UNSET;
  }

  async function download(): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      dictionaries.entries().map((d) => ({ label: d.tag, description: d.licence, entry: d })),
      { title: "Download spelling dictionary", placeHolder: "Language" },
    );
    if (!pick) return;
    const yes = "Download";
    const answer = await vscode.window.showInformationMessage(
      dictionaries.licenceNotice(pick.entry),
      { modal: true },
      yes,
    );
    if (answer !== yes) return;
    try {
      await dictionaries.download(pick.entry, fetchBytes);
      dictionaries.accepted(pick.entry.tag);
      await setSource(pick.entry.tag);
      deps.log(`Vern spell: installed the ${pick.entry.tag} dictionary (${pick.entry.licence}).`);
      deps.onChange();
    } catch (e) {
      deps.log(`Vern spell: dictionary download failed: ${(e as Error).message}`);
      void vscode.window.showErrorMessage(
        `Vern: dictionary not installed: ${(e as Error).message}`,
      );
    }
  }

  async function add(): Promise<void> {
    const tag = (
      await vscode.window.showInputBox({
        prompt: "Language tag (BCP 47) of the dictionary",
        ignoreFocusOut: true,
      })
    )?.trim();
    if (!tag) return;
    const files = await vscode.window.showOpenDialog({
      canSelectMany: true,
      filters: { Hunspell: ["aff", "dic"] },
      title: "Choose the .aff and .dic files",
    });
    const aff = files?.find((f) => f.fsPath.endsWith(".aff"));
    const dic = files?.find((f) => f.fsPath.endsWith(".dic"));
    if (!aff || !dic) {
      if (files?.length) void vscode.window.showErrorMessage("Vern: choose one .aff and one .dic.");
      return;
    }
    try {
      const [a, d] = await Promise.all([readFile(aff.fsPath), readFile(dic.fsPath)]);
      if (a.length > MAX_BYTES || d.length > MAX_BYTES)
        throw new DictionaryDownloadError("a file is too large");
      dictionaries.store.addUser(tag, a, d);
      await setSource(tag);
      deps.log(`Vern spell: installed your own dictionary for ${tag}.`);
      deps.onChange();
    } catch (e) {
      deps.log(`Vern spell: dictionary not added: ${(e as Error).message}`);
      void vscode.window.showErrorMessage(`Vern: dictionary not added: ${(e as Error).message}`);
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(DOWNLOAD, download),
    vscode.commands.registerCommand(ADD, add),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.spell.sources")) cachedSources = UNSET;
    }),
  );
  return { dictionaries, offer };
}
