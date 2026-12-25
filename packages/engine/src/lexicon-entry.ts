import type { Entry } from "@vern/fieldworks/types";
import type { PanGlossEngine } from "./engine.ts";
import { isObj } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  LexiconEntryAllomorph,
  LexiconEntryItem,
  LexiconEntryMarkers,
  LexiconEntryMsa,
  LexiconEntryMsaKind,
  LexiconEntryOutcome,
  LexiconEntrySense,
  Result,
} from "./types.ts";

const MSA_KINDS = new Set<LexiconEntryMsaKind>(["stem", "inflectional", "derivational", "affix"]);

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `lexiconEntry: ${message}` },
});

function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== "string") return undefined;
    out[k] = val;
  }
  return out;
}

function optStringRecord(v: unknown): Record<string, string> | undefined | null {
  if (v === undefined || v === null) return undefined;
  return stringRecord(v) ?? null;
}

function optString(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" ? v : null;
}

function optStringArray(v: unknown): string[] | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return null;
  return v;
}

function mapMarkers(v: unknown): LexiconEntryMarkers | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return null;
  const prefix = optString(v.prefix);
  const postfix = optString(v.postfix);
  if (prefix === null || postfix === null) return null;
  return {
    ...(prefix !== undefined ? { prefix } : {}),
    ...(postfix !== undefined ? { postfix } : {}),
  };
}

function mapAllomorph(raw: unknown): LexiconEntryAllomorph | undefined {
  if (!isObj(raw) || typeof raw.id !== "string") return undefined;
  const form = stringRecord(raw.form);
  const morphType = stringRecord(raw.morphType);
  const markers = mapMarkers(raw.markers);
  if (!form || !morphType || markers === null) return undefined;
  return {
    id: raw.id,
    form,
    morphType,
    ...(markers !== undefined ? { markers } : {}),
  };
}

function mapMsa(raw: unknown): LexiconEntryMsa | undefined {
  if (!isObj(raw) || typeof raw.id !== "string") return undefined;
  if (typeof raw.kind !== "string" || !MSA_KINDS.has(raw.kind as LexiconEntryMsaKind))
    return undefined;
  const partOfSpeech = optString(raw.partOfSpeech);
  const fromPartOfSpeech = optString(raw.fromPartOfSpeech);
  const toPartOfSpeech = optString(raw.toPartOfSpeech);
  if (partOfSpeech === null || fromPartOfSpeech === null || toPartOfSpeech === null)
    return undefined;
  return {
    id: raw.id,
    kind: raw.kind as LexiconEntryMsaKind,
    ...(partOfSpeech !== undefined ? { partOfSpeech } : {}),
    ...(fromPartOfSpeech !== undefined ? { fromPartOfSpeech } : {}),
    ...(toPartOfSpeech !== undefined ? { toPartOfSpeech } : {}),
  };
}

function mapSense(raw: unknown): LexiconEntrySense | undefined {
  if (!isObj(raw) || typeof raw.id !== "string") return undefined;
  const gloss = stringRecord(raw.gloss);
  const msaId = optString(raw.msaId);
  const definition = optStringRecord(raw.definition);
  const posAbbr = optStringRecord(raw.posAbbr);
  const posName = optStringRecord(raw.posName);
  if (!gloss || msaId === null || definition === null || posAbbr === null || posName === null)
    return undefined;
  return {
    id: raw.id,
    ...(msaId !== undefined ? { msaId } : {}),
    gloss,
    ...(definition !== undefined ? { definition } : {}),
    ...(posAbbr !== undefined ? { posAbbr } : {}),
    ...(posName !== undefined ? { posName } : {}),
  };
}

function mapEntry(raw: unknown): LexiconEntryItem | undefined {
  if (!isObj(raw) || typeof raw.id !== "string") return undefined;
  const lexemeForm = stringRecord(raw.lexemeForm);
  const citationForm = optStringRecord(raw.citationForm);
  const headword = stringRecord(raw.headword);
  const morphType = stringRecord(raw.morphType);
  if (!lexemeForm || citationForm === null || !headword || !morphType) return undefined;
  let homograph: number | undefined;
  if (raw.homograph !== undefined && raw.homograph !== null) {
    if (typeof raw.homograph !== "number" || !Number.isInteger(raw.homograph) || raw.homograph < 0)
      return undefined;
    homograph = raw.homograph;
  }
  if (!Array.isArray(raw.allomorphs) || !Array.isArray(raw.msas) || !Array.isArray(raw.senses))
    return undefined;
  const allomorphs: LexiconEntryAllomorph[] = [];
  for (const a of raw.allomorphs) {
    const mapped = mapAllomorph(a);
    if (!mapped) return undefined;
    allomorphs.push(mapped);
  }
  const msas: LexiconEntryMsa[] = [];
  for (const m of raw.msas) {
    const mapped = mapMsa(m);
    if (!mapped) return undefined;
    msas.push(mapped);
  }
  const senses: LexiconEntrySense[] = [];
  for (const s of raw.senses) {
    const mapped = mapSense(s);
    if (!mapped) return undefined;
    senses.push(mapped);
  }
  return {
    id: raw.id,
    lexemeForm,
    ...(citationForm !== undefined ? { citationForm } : {}),
    headword,
    ...(homograph !== undefined ? { homograph } : {}),
    morphType,
    allomorphs,
    msas,
    senses,
  };
}

/** Maps a serve `lexiconEntry` reply (`PanGloss #1751`, v0.52.0). */
export function mapLexiconEntry(reply: ServeResult): Result<LexiconEntryOutcome> {
  if (!Array.isArray(reply.entries)) return bad("entries must be a list");
  const entries: LexiconEntryItem[] = [];
  for (const raw of reply.entries) {
    const entry = mapEntry(raw);
    if (!entry) return bad("an entry is malformed");
    entries.push(entry);
  }
  const missingIds = optStringArray(reply.missingIds);
  if (missingIds === null) return bad("missingIds must be a list of strings");
  return {
    ok: true,
    value: {
      entries,
      ...(missingIds !== undefined ? { missingIds } : {}),
    },
  };
}

/** Projects a `lexiconEntry` item (`PanGloss #1751`) into the `Entry` shape consumed by `EntryCard` and `headwordsOf`. */
export function entryFromLexiconItem(item: LexiconEntryItem): Entry {
  return {
    id: item.id,
    headword: item.headword,
    ...(item.citationForm !== undefined ? { citationForm: item.citationForm } : {}),
    lexemeForm: item.lexemeForm,
    morphType: item.morphType,
    ...(item.homograph !== undefined ? { homograph: item.homograph } : {}),
    allomorphs: item.allomorphs,
    senses: item.senses,
    entryRefs: [],
  };
}

export type LexiconEntryCapable = Partial<Pick<PanGlossEngine, "lexiconEntry" | "state">>;

/** True when `engine` exposes `lexiconEntry` and (when `state` is present) is ready with the capability advertised. */
export function canLexiconEntry(engine: LexiconEntryCapable | undefined): engine is {
  lexiconEntry: NonNullable<PanGlossEngine["lexiconEntry"]>;
  state?: PanGlossEngine["state"];
} {
  if (typeof engine?.lexiconEntry !== "function") return false;
  if (!engine.state) return true;
  return (
    engine.state.kind === "ready" && (engine.state.capabilities?.includes("lexiconEntry") ?? false)
  );
}

/**
 * Looks up a single entry by GUID via `engine.lexiconEntry` when available (`PanGloss #1751`),
 * falling back to `fallback` (e.g. a cached `ProjectIndex`) only when the engine is absent, lacks the op, or fails.
 */
export async function entryFromEngine(
  engine: LexiconEntryCapable | undefined,
  id: string,
  fallback?: { entry(id: string): Entry | undefined },
): Promise<Entry | undefined> {
  if (canLexiconEntry(engine)) {
    const res = await engine.lexiconEntry({ entryIds: [id] });
    if (res.ok) {
      const needle = id.toLowerCase();
      const item = res.value.entries.find((e) => e.id.toLowerCase() === needle);
      return item ? entryFromLexiconItem(item) : undefined;
    }
  }
  return fallback?.entry(id);
}
