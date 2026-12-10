import { createHash, randomBytes } from "node:crypto";
import { isObj } from "../internal/util.ts";
import {
  type AuthoredRef,
  type CanonicalFeature,
  type ClassSignature,
  type EntryAuthority,
  LEXICON_SCHEMA_VERSION,
  type LexiconDocument,
  type RootsError,
  type RootsResult,
  type SuppliedEntry,
  type ValidationState,
} from "./types.ts";

const fail = (
  code: string,
  message: string,
  details?: unknown,
): { ok: false; error: RootsError } => ({
  ok: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const ENTRY_ID = /^pgl_[A-Za-z0-9_-]{22}$/;
const SIG_ID = /^sig_[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/;

function encodeId(bytes: Uint8Array): string {
  let out = "";
  let n = 0;
  let bits = 0;
  for (const b of bytes) {
    n = ((n << 8) | b) & 0xffffff;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += B64[(n >> bits) & 63];
    }
  }
  if (bits > 0) out += B64[(n << (6 - bits)) & 63];
  return `pgl_${out}`;
}

function decodeId(id: string): Uint8Array | undefined {
  if (!ENTRY_ID.test(id)) return undefined;
  const out: number[] = [];
  let n = 0;
  let bits = 0;
  for (const c of id.slice(4)) {
    n = ((n << 6) | B64.indexOf(c)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((n >> bits) & 255);
    }
  }
  const bytes = Uint8Array.from(out.slice(0, 16));
  return encodeId(bytes) === id ? bytes : undefined; // reject non-canonical trailing bits
}

/** A new entry id from 16 random bytes (injectable for tests). */
export function newEntryId(random: () => Uint8Array = () => randomBytes(16)): string {
  return encodeId(random());
}

/** The D-format GUID string PanGloss derives from an entry id (`to_dotnet_guid_string`: bytes in order). */
export function guidFromEntryId(id: string): string {
  const b = decodeId(id);
  if (!b) throw new Error(`invalid entry id ${id}`);
  const x = Array.from(b);
  const h = x.map((v) => v.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function nowDate(d: Date = new Date()): string {
  return d.toISOString().replace("T", " ").replace("Z", "");
}

const ref = (r: AuthoredRef): AuthoredRef => ({ id: r.id, label: r.label });

/** PanGloss orders ids by Rust `String` comparison, i.e. UTF-8 byte order (not UTF-16 code units). */
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const byRefId = (a: AuthoredRef, b: AuthoredRef) => byBytes(a.id, b.id);

function sortFeature(f: CanonicalFeature): CanonicalFeature {
  return {
    feature: ref(f.feature),
    value:
      "symbolic" in f.value
        ? { symbolic: f.value.symbolic.map(ref).sort(byRefId) }
        : { complex: sortFeatures(f.value.complex) },
  };
}
const sortFeatures = (fs: CanonicalFeature[]): CanonicalFeature[] =>
  fs.map(sortFeature).sort((a, b) => byBytes(a.feature.id, b.feature.id));

interface IdentityFeature {
  id: string;
  symbolic?: string[];
  complex?: IdentityFeature[];
}
const identityFeature = (f: CanonicalFeature): IdentityFeature =>
  "symbolic" in f.value
    ? { id: f.feature.id, symbolic: f.value.symbolic.map((v) => v.id) }
    : { id: f.feature.id, complex: f.value.complex.map(identityFeature) };

/**
 * A class signature from its authored parts, as PanGloss builds it (pg-lexicon `signature.rs`):
 * the identity is the JSON `{"pos":<id|null>,"features":[...],"mpr":[...]}` with feature rows and
 * symbolic/MPR ids sorted by authored id; labels are carried but never hashed; the id is `sig_` +
 * sha256 of that text. Reproduces the golden vector of `tests/class_catalog.rs` at v0.39.21.
 */
export function encodeSignature(parts: {
  pos: AuthoredRef | null;
  features: CanonicalFeature[];
  mpr: AuthoredRef[];
  entryCount: number;
}): ClassSignature {
  const pos = parts.pos ? ref(parts.pos) : null;
  const features = sortFeatures(parts.features);
  const mpr = parts.mpr.map(ref).sort(byRefId);
  const encoding = JSON.stringify({
    pos: pos?.id ?? null,
    features: features.map(identityFeature),
    mpr: mpr.map((m) => m.id),
  });
  return {
    id: `sig_${createHash("sha256").update(encoding).digest("hex")}`,
    pos,
    features,
    mpr,
    canonicalEncoding: encoding,
    entryCount: parts.entryCount,
  };
}

/** The feature PanGloss always sets: the part of speech is feature 0, `__pos__` (`resolve_features`). */
export function posFeature(pos: AuthoredRef): CanonicalFeature {
  return { feature: { id: "__pos__", label: "partsOfSpeech" }, value: { symbolic: [ref(pos)] } };
}

/**
 * The signature of a class named by its part of speech (plus optional MPR features), in the shape
 * PanGloss's ClassCatalog gives it: `__pos__` is a feature of every stem.
 */
export function posSignature(
  pos: AuthoredRef,
  entryCount: number,
  mpr: AuthoredRef[] = [],
): ClassSignature {
  return encodeSignature({ pos, features: [posFeature(pos)], mpr, entryCount });
}

export function emptyDocument(
  grammarName: string,
  fingerprint: string,
  glossLanguage: string | null,
): LexiconDocument {
  return {
    schemaVersion: LEXICON_SCHEMA_VERSION,
    grammarName,
    sourceGrammarFingerprint: fingerprint,
    glossLanguage,
    signatures: [],
    entries: [],
  };
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Sort everything that has a defined order, so equal content is equal text. */
export function normalizeDocument(d: LexiconDocument): LexiconDocument {
  const referenced = new Set(d.entries.flatMap((e) => e.signatures));
  return {
    ...d,
    signatures: d.signatures.filter((s) => referenced.has(s.id)).sort(byId),
    entries: d.entries
      .map((e) => ({ ...e, signatures: [...new Set(e.signatures)].sort() }))
      .sort(byId),
  };
}

const feature = (f: CanonicalFeature): CanonicalFeature => ({
  feature: ref(f.feature),
  value:
    "symbolic" in f.value
      ? { symbolic: f.value.symbolic.map(ref) }
      : { complex: f.value.complex.map(feature) },
});

/** Fixed key order, so the file diffs cleanly in git. */
export function serializeLexiconDocument(doc: LexiconDocument): string {
  const d = normalizeDocument(doc);
  const out = {
    schemaVersion: d.schemaVersion,
    grammarName: d.grammarName,
    sourceGrammarFingerprint: d.sourceGrammarFingerprint,
    glossLanguage: d.glossLanguage,
    signatures: d.signatures.map((s) => ({
      id: s.id,
      pos: s.pos ? ref(s.pos) : null,
      features: s.features.map(feature),
      mpr: s.mpr.map(ref),
      canonicalEncoding: s.canonicalEncoding,
      entryCount: s.entryCount,
    })),
    entries: d.entries.map((e) => ({
      id: e.id,
      stem: e.stem,
      gloss: e.gloss,
      signatures: e.signatures,
      dateCreated: e.dateCreated,
      dateModified: e.dateModified,
      authority: e.authority,
      state: e.state,
    })),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

const isStr = (v: unknown): v is string => typeof v === "string";

function isRef(v: unknown): v is AuthoredRef {
  return isObj(v) && isStr(v.id) && isStr(v.label);
}
function isFeature(v: unknown): v is CanonicalFeature {
  if (!isObj(v) || !isRef(v.feature) || !isObj(v.value)) return false;
  const { symbolic, complex } = v.value;
  if (Array.isArray(symbolic)) return symbolic.every(isRef);
  return Array.isArray(complex) && complex.every(isFeature);
}
/** Whether `v` has the shape of a `ClassSignature` (the id's format is checked separately). */
export function isClassSignature(v: unknown): v is ClassSignature {
  return (
    isObj(v) &&
    isStr(v.id) &&
    (v.pos === null || isRef(v.pos)) &&
    Array.isArray(v.features) &&
    v.features.every(isFeature) &&
    Array.isArray(v.mpr) &&
    v.mpr.every(isRef) &&
    isStr(v.canonicalEncoding) &&
    typeof v.entryCount === "number"
  );
}

function checkAuthority(a: unknown, id: string): RootsError | undefined {
  if (a === "supplied") return undefined;
  const o = isObj(a) && isObj(a.suppliedOverride) ? a.suppliedOverride : undefined;
  if (!o || !isStr(o.officialEntryId) || !(o.note === null || isStr(o.note))) {
    return { code: "invalid_authority", message: `entry ${id} has an unknown authority` };
  }
  if (o.officialEntryId.toLowerCase() !== guidFromEntryId(id)) {
    return {
      code: "invalid_override",
      message: "an override must carry the entry's own 128-bit identity",
    };
  }
  return undefined;
}

function checkState(s: unknown, id: string): RootsError | undefined {
  if (s === "active") return undefined;
  const ok =
    isObj(s) &&
    ((isObj(s.inactive) &&
      Array.isArray(s.inactive.diagnostics) &&
      s.inactive.diagnostics.every(isStr)) ||
      (isObj(s.superseded) && isStr(s.superseded.officialEntryId)));
  return ok ? undefined : { code: "invalid_state", message: `entry ${id} has an unknown state` };
}

/** Validate a decoded document with the checks PanGloss applies on import (minus the grammar lookups). */
export function validateLexiconDocument(v: unknown): RootsResult<LexiconDocument> {
  if (!isObj(v)) return fail("invalid_document", "the lexicon document must be an object");
  if (v.schemaVersion !== LEXICON_SCHEMA_VERSION) {
    return fail(
      "unsupported_schema",
      `unsupported lexicon schema version ${String(v.schemaVersion)} (this vern reads only version ${LEXICON_SCHEMA_VERSION}); recreate the roots file, it is not converted`,
    );
  }
  if (!isStr(v.grammarName) || !isStr(v.sourceGrammarFingerprint)) {
    return fail("invalid_document", "grammarName and sourceGrammarFingerprint must be strings");
  }
  if (!(v.glossLanguage === null || isStr(v.glossLanguage))) {
    return fail("invalid_document", "glossLanguage must be a string or null");
  }
  if (!Array.isArray(v.signatures) || !Array.isArray(v.entries)) {
    return fail("invalid_document", "signatures and entries must be arrays");
  }
  const mapped = new Set<string>();
  for (const s of v.signatures) {
    if (!isClassSignature(s)) return fail("invalid_document", "a signature mapping is malformed");
    if (!SIG_ID.test(s.id)) return fail("invalid_signature_id", `bad signature id ${s.id}`);
    if (mapped.has(s.id))
      return fail("duplicate_signature_mapping", `duplicate signature mapping ${s.id}`);
    mapped.add(s.id);
  }
  const seen = new Set<string>();
  for (const e of v.entries) {
    if (
      !isObj(e) ||
      !isStr(e.id) ||
      !isStr(e.stem) ||
      !isStr(e.gloss) ||
      !Array.isArray(e.signatures)
    ) {
      return fail("invalid_document", "an entry is malformed");
    }
    if (!decodeId(e.id)) return fail("invalid_entry_id", `bad entry id ${e.id}`);
    if (seen.has(e.id)) return fail("duplicate_entry_id", `duplicate entry id ${e.id}`);
    seen.add(e.id);
    if (e.stem.trim() === "") return fail("invalid_stem", "a stem cannot be empty", { id: e.id });
    if (e.signatures.length === 0)
      return fail("invalid_signatures", "an entry needs at least one class", { id: e.id });
    const sigs = e.signatures as unknown[];
    if (!sigs.every((s): s is string => isStr(s) && SIG_ID.test(s))) {
      return fail("invalid_signature_id", "an entry has a malformed signature id", { id: e.id });
    }
    if (new Set(sigs).size !== sigs.length) {
      return fail("duplicate_signature_reference", "an entry repeats a class", { id: e.id });
    }
    if (sigs.some((s) => !mapped.has(s))) {
      return fail("missing_signature_mapping", "an entry references an unmapped class", {
        id: e.id,
      });
    }
    if (e.gloss !== "" && v.glossLanguage === null) {
      return fail("gloss_language_required", "a non-blank gloss needs a gloss language");
    }
    if (
      !isStr(e.dateCreated) ||
      !DATE.test(e.dateCreated) ||
      !isStr(e.dateModified) ||
      !DATE.test(e.dateModified)
    ) {
      return fail("invalid_date", "dates are UTC yyyy-MM-dd HH:mm:ss.fff", { id: e.id });
    }
    const bad = checkAuthority(e.authority, e.id) ?? checkState(e.state, e.id);
    if (bad) return { ok: false, error: bad };
  }
  return { ok: true, value: normalizeDocument(v as unknown as LexiconDocument) };
}

export function parseLexiconDocument(text: string): RootsResult<LexiconDocument> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail(
      "invalid_json",
      `invalid lexicon JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return validateLexiconDocument(raw);
}

export interface NewRoot {
  stem: string;
  gloss: string;
  /** The class(es) picked; each is stored in the document's mappings. */
  signatures: ClassSignature[];
  id?: string;
}

/** Add one root as a pure function of the document; the result is validated and normalized. */
export function addRoot(
  doc: LexiconDocument,
  root: NewRoot,
  opts: { now?: string } = {},
): RootsResult<{ document: LexiconDocument; entry: SuppliedEntry }> {
  const stem = root.stem.trim();
  if (stem === "") return fail("invalid_stem", "a stem cannot be empty");
  if (root.signatures.length === 0) return fail("invalid_signatures", "pick at least one class");
  const now = opts.now ?? nowDate();
  const authority: EntryAuthority = "supplied";
  const state: ValidationState = "active";
  const entry: SuppliedEntry = {
    id: root.id ?? newEntryId(),
    stem,
    gloss: root.gloss.trim(),
    signatures: [...new Set(root.signatures.map((s) => s.id))].sort(),
    dateCreated: now,
    dateModified: now,
    authority,
    state,
  };
  const mappings = new Map(doc.signatures.map((s) => [s.id, s]));
  for (const s of root.signatures) mappings.set(s.id, s);
  const next = validateLexiconDocument({
    ...doc,
    signatures: [...mappings.values()],
    entries: [...doc.entries, entry],
  });
  if (!next.ok) return next;
  return { ok: true, value: { document: next.value, entry } };
}
