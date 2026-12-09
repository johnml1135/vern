import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import list from "./data/dictionaries.json" with { type: "json" };

/** One pinned wooorm/dictionaries release: what to download, how to check it, and under which licence. */
export interface DictionaryEntry {
  /** BCP 47 tag, as wooorm names the folder (`en-GB`, `sr-Latn`). */
  tag: string;
  /** The npm package, `dictionary-<x>`. */
  package: string;
  /** A pinned version, never a range. */
  version: string;
  /** SPDX expression, shown before anything is downloaded. */
  licence: string;
  aff: { bytes: number; sha256: string };
  dic: { bytes: number; sha256: string };
}

export interface DictionaryList {
  source: string;
  urlTemplate: string;
  dictionaries: DictionaryEntry[];
}

/** The pinned list (`scripts/gen-spell-dictionaries.mjs` writes it; dictionaries themselves are never vendored). */
export const PINNED_DICTIONARIES: DictionaryList = list as DictionaryList;

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** What is wrong with a pinned list: every entry needs a pinned version, both hashes and a licence. */
export function dictionaryListProblems(l: DictionaryList = PINNED_DICTIONARIES): string[] {
  const out: string[] = [];
  if (!Array.isArray(l.dictionaries) || l.dictionaries.length === 0) return ["no dictionaries"];
  const tags = new Set<string>();
  for (const d of l.dictionaries) {
    const id = d.tag || "(no tag)";
    if (!d.tag) out.push(`${id}: tag`);
    else if (tags.has(d.tag.toLowerCase())) out.push(`${id}: duplicate tag`);
    else tags.add(d.tag.toLowerCase());
    if (!/^dictionary-[a-z0-9-]+$/.test(d.package ?? "")) out.push(`${id}: package`);
    if (!/^\d+\.\d+\.\d+$/.test(d.version ?? "")) out.push(`${id}: version is not pinned`);
    if (!/^[0-9a-f]{64}$/.test(d.aff?.sha256 ?? "")) out.push(`${id}: aff sha256`);
    if (!/^[0-9a-f]{64}$/.test(d.dic?.sha256 ?? "")) out.push(`${id}: dic sha256`);
    if (!d.licence?.trim()) out.push(`${id}: licence`);
  }
  return out;
}

const lower = (s: string) => s.toLowerCase();
const primary = (s: string) => lower(s).split("-")[0] ?? "";

/**
 * The pinned entry for a language tag: the exact tag first, then the same primary subtag when exactly one
 * regional or script variant matches, else the bare primary tag (`en-NZ` -> `en`). Undefined when none fits.
 */
export function dictionaryFor(
  tag: string,
  l: DictionaryList = PINNED_DICTIONARIES,
): DictionaryEntry | undefined {
  const exact = l.dictionaries.find((d) => lower(d.tag) === lower(tag));
  if (exact) return exact;
  const bare = l.dictionaries.find((d) => lower(d.tag) === primary(tag));
  if (bare) return bare;
  const same = l.dictionaries.filter((d) => primary(d.tag) === primary(tag));
  return same.length === 1 ? same[0] : undefined;
}

/** The per-language choice in `vern.spell.sources`. */
export type SourceChoice = "grammar" | "dictionary" | "off";

/** The source one language is checked with. `unchecked` is quiet: no source holds the language. */
export type SpellSource = "grammar" | "dictionary" | "unchecked" | "off";

/** Reads `vern.spell.sources`: tag -> `grammar | dictionary | off`; anything else is dropped. */
export function parseSourceOverrides(raw: unknown): Map<string, SourceChoice> {
  const out = new Map<string, SourceChoice>();
  if (typeof raw !== "object" || raw === null) return out;
  for (const [tag, v] of Object.entries(raw)) {
    if (v === "grammar" || v === "dictionary" || v === "off") out.set(lower(tag), v);
  }
  return out;
}

/**
 * One source per language, never both. The override wins (`off` is no check at all). Otherwise the project's grammar
 * if the language has one, else a Hunspell dictionary when one is installed, else unchecked. An override asking for
 * `grammar` where there is none, or for `dictionary` where none is installed, leaves the language unchecked.
 */
export function chooseSource(
  tag: string | undefined,
  o: {
    hasGrammar: boolean;
    overrides: ReadonlyMap<string, SourceChoice>;
    hasDictionary(tag: string): boolean;
  },
): SpellSource {
  const choice = tag === undefined ? undefined : o.overrides.get(lower(tag));
  if (choice === "off") return "off";
  const dict = tag !== undefined && o.hasDictionary(tag);
  if (choice === "grammar") return o.hasGrammar ? "grammar" : "unchecked";
  if (choice === "dictionary") return dict ? "dictionary" : "unchecked";
  if (o.hasGrammar) return "grammar";
  return dict ? "dictionary" : "unchecked";
}

/** A dictionary on disk: `<prefix>.aff`, `<prefix>.dic` and `<prefix>.pgdict.json`, as PanGloss `--dictionary` reads them. */
export interface DictionaryPack {
  language: string;
  prefix: string;
  /** `pinned` came from the list and was checked against its hashes; `user` is the user's own pair. */
  origin: "pinned" | "user";
}

/**
 * The `ready` capability PanGloss lists when at least one pack is loaded (PanGloss #914, branch multi-source-914,
 * PROVISIONAL until merged): `dictionaries`.
 */
export const DICTIONARIES_CAPABILITY = "dictionaries";

/** `serve` arguments for the packs: one repeatable `--dictionary <language>=<absolute prefix>` each (#914, provisional). */
export function dictionaryArgs(packs: readonly DictionaryPack[]): string[] {
  return packs.flatMap((p) => ["--dictionary", `${p.language}=${p.prefix}`]);
}

/**
 * Whether `pangloss --describe` (its JSON) lists `--dictionary` among the flags of `serve`. This is the signal for
 * passing the flag: a PanGloss without #914 rejects it and would not start.
 */
export function describeHasDictionaryFlag(describe: unknown): boolean {
  const commands = (describe as { commands?: unknown })?.commands;
  if (!Array.isArray(commands)) return false;
  const serve = commands.find((c) => (c as { name?: unknown })?.name === "serve") as
    | { flags?: unknown }
    | undefined;
  return (
    Array.isArray(serve?.flags) &&
    serve.flags.some((f) => (f as { name?: unknown })?.name === "--dictionary")
  );
}

/** A language tag fit for a folder name and a `--dictionary` argument: BCP 47 shaped, no dots or separators. */
export const isLanguageTag = (tag: string): boolean =>
  /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(tag);

/** Fetches a URL; must stop and fail when the body would pass `maxBytes`. */
export type FetchBytes = (url: string, maxBytes: number) => Promise<Uint8Array>;

export class DictionaryDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DictionaryDownloadError";
  }
}

/** The download URL of one file of a pinned entry. */
export function dictionaryUrl(
  d: DictionaryEntry,
  ext: "aff" | "dic",
  l: DictionaryList = PINNED_DICTIONARIES,
): string {
  return l.urlTemplate
    .replace("{package}", d.package)
    .replace("{version}", d.version)
    .replace("{ext}", ext);
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * Dictionaries in the extension's global storage (`dir`): `pinned/<tag>@<version>/` for downloads and `user/<tag>/`
 * for the user's own .aff/.dic. Nothing is bundled. A user-supplied pair wins over a downloaded one.
 */
export class DictionaryStore {
  readonly #dir: string;
  readonly #hash: (b: Uint8Array) => string;
  // Verified packs by lower-cased tag (undefined = checked and absent). A pack is hashed once, when first looked up
  // after startup or after `refresh()`, or when it is installed here; never per word or per span.
  readonly #verified = new Map<string, DictionaryPack | undefined>();
  constructor(dir: string, hash: (b: Uint8Array) => string = sha256) {
    this.#dir = dir;
    this.#hash = hash;
  }

  /** Forget what was verified: the packs on disk changed (dictionariesChanged). The next lookups hash again, once. */
  refresh(): void {
    this.#verified.clear();
  }

  #pinnedDir(d: DictionaryEntry) {
    return join(this.#dir, "pinned", `${safe(d.tag)}@${d.version}`);
  }
  #userDir(tag: string) {
    return join(this.#dir, "user", safe(lower(tag)));
  }

  /** The installed pack for a tag, or undefined. A pinned file is re-hashed, so a corrupted copy is not used. */
  packFor(tag: string, l: DictionaryList = PINNED_DICTIONARIES): DictionaryPack | undefined {
    if (!isLanguageTag(tag)) return undefined;
    const key = lower(tag);
    if (this.#verified.has(key)) return this.#verified.get(key);
    const found = this.#find(tag, l);
    this.#verified.set(key, found);
    return found;
  }

  #find(tag: string, l: DictionaryList): DictionaryPack | undefined {
    const user = this.#userDir(tag);
    if (this.#complete(user)) return { language: tag, prefix: join(user, "index"), origin: "user" };
    const d = dictionaryFor(tag, l);
    if (!d) return undefined;
    const dir = this.#pinnedDir(d);
    try {
      if (
        this.#hash(readFileSync(join(dir, "index.aff"))) !== d.aff.sha256 ||
        this.#hash(readFileSync(join(dir, "index.dic"))) !== d.dic.sha256
      )
        return undefined;
    } catch {
      return undefined;
    }
    if (!existsSync(join(dir, "index.pgdict.json"))) return undefined;
    return { language: tag, prefix: join(dir, "index"), origin: "pinned" };
  }

  /** Every installed pack: the pinned ones that pass their hashes and the user's own pairs. */
  installed(l: DictionaryList = PINNED_DICTIONARIES): DictionaryPack[] {
    const tags = new Set(l.dictionaries.map((d) => d.tag));
    try {
      for (const t of readdirSync(join(this.#dir, "user"))) tags.add(t);
    } catch {
      // No user packs yet.
    }
    const out: DictionaryPack[] = [];
    for (const t of tags) {
      const p = this.packFor(t, l);
      if (p) out.push(p);
    }
    return out;
  }

  #complete(dir: string): boolean {
    return ["aff", "dic", "pgdict.json"].every((e) => existsSync(join(dir, `index.${e}`)));
  }

  /**
   * Download one pinned dictionary and keep it only if both files match the pinned sha256 (and size). The caller
   * has already shown `d.licence` and been told yes. Nothing is written when a check fails.
   */
  async download(
    d: DictionaryEntry,
    fetchBytes: FetchBytes,
    l: DictionaryList = PINNED_DICTIONARIES,
  ): Promise<DictionaryPack> {
    const got: Record<"aff" | "dic", Uint8Array> = {
      aff: await fetchBytes(dictionaryUrl(d, "aff", l), d.aff.bytes),
      dic: await fetchBytes(dictionaryUrl(d, "dic", l), d.dic.bytes),
    };
    for (const ext of ["aff", "dic"] as const) {
      const want = d[ext];
      if (got[ext].length !== want.bytes || this.#hash(got[ext]) !== want.sha256)
        throw new DictionaryDownloadError(
          `${d.package}@${d.version} index.${ext} does not match the pinned sha256; nothing was kept`,
        );
    }
    const dir = this.#pinnedDir(d);
    const tmp = `${dir}.part`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "index.aff"), got.aff);
    writeFileSync(join(tmp, "index.dic"), got.dic);
    // PanGloss reads the licence and version from this manifest; both come from the pinned list.
    writeFileSync(
      join(tmp, "index.pgdict.json"),
      `${JSON.stringify({ version: d.version, licence: d.licence })}\n`,
    );
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
    // Both files were just verified against the pinned hashes: no second hashing.
    this.refresh();
    const pack: DictionaryPack = { language: d.tag, prefix: join(dir, "index"), origin: "pinned" };
    if (!this.#complete(this.#userDir(d.tag))) this.#verified.set(lower(d.tag), pack);
    return pack;
  }

  /** Keep the user's own pair for a tag (copied, so moving the originals does not break spelling). */
  addUser(tag: string, aff: Uint8Array, dic: Uint8Array): DictionaryPack {
    if (!isLanguageTag(tag))
      throw new DictionaryDownloadError(`"${tag}" is not a language tag such as sw or en-GB`);
    if (aff.length === 0 || dic.length === 0)
      throw new DictionaryDownloadError("the .aff and .dic files must not be empty");
    const dir = this.#userDir(tag);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.aff"), aff);
    writeFileSync(join(dir, "index.dic"), dic);
    writeFileSync(
      join(dir, "index.pgdict.json"),
      `${JSON.stringify({ version: "user-supplied", licence: "user-supplied" })}\n`,
    );
    this.refresh();
    return {
      language: tag,
      prefix: join(dir, "index"),
      origin: "user",
    };
  }
}
