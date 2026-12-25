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

/** What PanGloss parses with of a lexicon: two documents with the same answer here change nothing for a serve. */
export const lexiconContent = (d: LexiconDocument): string => {
  const { signatures, entries } = normalizeDocument(d);
  return JSON.stringify([signatures, entries]);
};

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

const authorityOut = (a: EntryAuthority): EntryAuthority =>
  a === "supplied"
    ? a
    : {
        suppliedOverride: {
          officialEntryId: a.suppliedOverride.officialEntryId,
          note: a.suppliedOverride.note,
        },
      };

const stateOut = (s: ValidationState): ValidationState =>
  s === "active"
    ? s
    : "inactive" in s
      ? { inactive: { diagnostics: [...s.inactive.diagnostics] } }
      : { superseded: { officialEntryId: s.superseded.officialEntryId } };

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
      authority: authorityOut(e.authority),
      state: stateOut(e.state),
    })),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * The document exactly as PanGloss reads it: schemaVersion 2 keys only, picked (never spread), so a stray key of the
 * in-memory object (`properNoun`, a snake_case spelling, a UI field) cannot reach the wire. It is the file's text
 * parsed again, so the wire and the file are one thing.
 */
export function toWire(doc: LexiconDocument): LexiconDocument {
  return JSON.parse(serializeLexiconDocument(doc)) as LexiconDocument;
}

const isStr = (v: unknown): v is string => typeof v === "string";

const DOC_KEYS = [
  "schemaVersion",
  "grammarName",
  "sourceGrammarFingerprint",
  "glossLanguage",
  "signatures",
  "entries",
];
const SIG_KEYS = ["id", "pos", "features", "mpr", "canonicalEncoding", "entryCount"];
const ENTRY_KEYS = [
  "id",
  "stem",
  "gloss",
  "signatures",
  "dateCreated",
  "dateModified",
  "authority",
  "state",
];

/**
 * The first key of `v` the schema lacks, at any depth, as "key in path"; PanGloss refuses such a document, so
 * vern refuses it first (the roots file is hand-editable and the in-memory objects are shared with the picker).
 * Shapes are not checked here: a wrong shape is left to the checks after it.
 */
function strayKey(v: unknown, where: string, allowed: readonly string[]): string | undefined {
  if (!isObj(v)) return undefined;
  const k = Object.keys(v).find((key) => !allowed.includes(key));
  return k === undefined ? undefined : `unknown key "${k}" in ${where}`;
}
const strayInRef = (v: unknown, where: string) =>
  v === null ? undefined : strayKey(v, where, ["id", "label"]);
function strayInFeature(f: unknown, where: string): string | undefined {
  if (!isObj(f)) return undefined;
  const bad = strayKey(f, where, ["feature", "value"]) ?? strayInRef(f.feature, `${where}.feature`);
  if (bad || !isObj(f.value)) return bad;
  const value = `${where}.value`;
  const inValue = strayKey(f.value, value, ["symbolic", "complex"]);
  if (inValue) return inValue;
  if (Array.isArray(f.value.symbolic)) {
    for (const [i, r] of f.value.symbolic.entries()) {
      const b = strayInRef(r, `${value}.symbolic[${i}]`);
      if (b) return b;
    }
  }
  if (Array.isArray(f.value.complex)) {
    for (const [i, c] of f.value.complex.entries()) {
      const b = strayInFeature(c, `${value}.complex[${i}]`);
      if (b) return b;
    }
  }
  return undefined;
}
function strayInDocument(v: Record<string, unknown>): string | undefined {
  const top = strayKey(v, "the document", DOC_KEYS);
  if (top) return top;
  if (Array.isArray(v.signatures)) {
    for (const [i, s] of v.signatures.entries()) {
      const where = `signatures[${i}]`;
      const bad = strayKey(s, where, SIG_KEYS);
      if (bad) return bad;
      if (!isObj(s)) continue;
      const inPos = strayInRef(s.pos, `${where}.pos`);
      if (inPos) return inPos;
      for (const [j, f] of (Array.isArray(s.features) ? s.features : []).entries()) {
        const b = strayInFeature(f, `${where}.features[${j}]`);
        if (b) return b;
      }
      for (const [j, m] of (Array.isArray(s.mpr) ? s.mpr : []).entries()) {
        const b = strayInRef(m, `${where}.mpr[${j}]`);
        if (b) return b;
      }
    }
  }
  if (Array.isArray(v.entries)) {
    for (const [i, e] of v.entries.entries()) {
      const where = `entries[${i}]`;
      const bad = strayKey(e, where, ENTRY_KEYS);
      if (bad) return bad;
      if (!isObj(e)) continue;
      const a = e.authority;
      if (isObj(a)) {
        const b =
          strayKey(a, `${where}.authority`, ["suppliedOverride"]) ??
          strayKey(a.suppliedOverride, `${where}.authority.suppliedOverride`, [
            "officialEntryId",
            "note",
          ]);
        if (b) return b;
      }
      const st = e.state;
      if (isObj(st)) {
        const b =
          strayKey(st, `${where}.state`, ["inactive", "superseded"]) ??
          strayKey(st.inactive, `${where}.state.inactive`, ["diagnostics"]) ??
          strayKey(st.superseded, `${where}.state.superseded`, ["officialEntryId"]);
        if (b) return b;
      }
    }
  }
  return undefined;
}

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
  const stray = strayInDocument(v);
  if (stray) return fail("invalid_document", `${stray}; PanGloss refuses any key the schema lacks`);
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

/**
 * Update an existing root in place, preserving its `id`, `dateCreated`, and `authority`.
 * Unreferenced signatures are pruned by normalization.
 */
export function updateRoot(
  doc: LexiconDocument,
  id: string,
  root: Omit<NewRoot, "id">,
  opts: { now?: string } = {},
): RootsResult<{ document: LexiconDocument; entry: SuppliedEntry }> {
  const existing = doc.entries.find((e) => e.id === id);
  if (!existing) return fail("not_found", "This added stem is no longer in the added words file.");
  const stem = root.stem.trim();
  if (stem === "") return fail("invalid_stem", "a stem cannot be empty");
  if (root.signatures.length === 0) return fail("invalid_signatures", "pick at least one class");
  const entry: SuppliedEntry = {
    id: existing.id,
    stem,
    gloss: root.gloss.trim(),
    signatures: [...new Set(root.signatures.map((s) => s.id))].sort(),
    dateCreated: existing.dateCreated,
    dateModified: opts.now ?? nowDate(),
    authority: existing.authority,
    state: "active",
  };
  const mappings = new Map(doc.signatures.map((s) => [s.id, s]));
  for (const s of root.signatures) mappings.set(s.id, s);
  const next = validateLexiconDocument({
    ...doc,
    signatures: [...mappings.values()],
    entries: doc.entries.map((e) => (e.id === id ? entry : e)),
  });
  if (!next.ok) return next;
  return { ok: true, value: { document: next.value, entry } };
}

/** Remove an existing root by id; unreferenced signatures are pruned by normalization. */
export function removeRoot(
  doc: LexiconDocument,
  id: string,
): RootsResult<{
  document: LexiconDocument;
  removed: SuppliedEntry;
  removedSignatures: ClassSignature[];
}> {
  const removed = doc.entries.find((e) => e.id === id);
  if (!removed) return fail("not_found", "This added stem is no longer in the added words file.");
  const removedSignatures = doc.signatures.filter((s) => removed.signatures.includes(s.id));
  const next = validateLexiconDocument({
    ...doc,
    entries: doc.entries.filter((e) => e.id !== id),
  });
  if (!next.ok) return next;
  return { ok: true, value: { document: next.value, removed, removedSignatures } };
}

/** Restore a previously removed root entry with its exact id, authority, state, dates, and signatures. */
export function restoreRoot(
  doc: LexiconDocument,
  entry: SuppliedEntry,
  signatures: readonly ClassSignature[],
): RootsResult<{ document: LexiconDocument; entry: SuppliedEntry }> {
  const mappings = new Map(doc.signatures.map((s) => [s.id, s]));
  for (const s of signatures) mappings.set(s.id, s);
  const next = validateLexiconDocument({
    ...doc,
    signatures: [...mappings.values()],
    entries: [...doc.entries, entry],
  });
  if (!next.ok) return next;
  return { ok: true, value: { document: next.value, entry } };
}
