import { isObj } from "./internal/util.ts";
import type { AuthoredRef, CanonicalFeature, ClassSignature } from "./roots/types.ts";
import type { ServeResult } from "./serve-client.ts";
import type { EngineError, InventoryOutcome, Result, StemClassEntry } from "./types.ts";

// Maps a serve `inventory` reply (PanGloss #1111, v0.39.26). Only `stemClasses` is read: the segment classes and
// phonological features of the same answer belong to `match`, which vern does not use. The wire is hand-mirrored
// from PanGloss's `packages/service-types` (`StemClass`, `InventoryAnswer`), as `stems` is.

const SIG_ID = /^sig_[0-9a-f]{64}$/;

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `inventory: ${message}` },
});

const isRef = (v: unknown): v is AuthoredRef =>
  isObj(v) && typeof v.id === "string" && typeof v.label === "string";

const isFeature = (v: unknown): v is CanonicalFeature => {
  if (!isObj(v) || !isRef(v.feature) || !isObj(v.value)) return false;
  const { symbolic, complex } = v.value;
  if (Array.isArray(symbolic)) return symbolic.every(isRef);
  return Array.isArray(complex) && complex.every(isFeature);
};

function mapClass(raw: unknown): StemClassEntry | undefined {
  if (
    !isObj(raw) ||
    typeof raw.id !== "string" ||
    !SIG_ID.test(raw.id) ||
    typeof raw.canonicalEncoding !== "string" ||
    typeof raw.entryCount !== "number" ||
    !(raw.pos === undefined || raw.pos === null || isRef(raw.pos)) ||
    !Array.isArray(raw.features) ||
    !raw.features.every(isFeature) ||
    !Array.isArray(raw.mpr) ||
    !raw.mpr.every(isRef)
  )
    return undefined;
  return {
    id: raw.id,
    pos: raw.pos ?? null,
    features: raw.features,
    mpr: raw.mpr,
    canonicalEncoding: raw.canonicalEncoding,
    entryCount: raw.entryCount,
    // Present only when the POS catalog says so; absent is "unknown or not a proper noun".
    ...(raw.properNoun === true ? { properNoun: true as const } : {}),
  };
}

/**
 * The outcome of an `inventory` reply. `stemClasses` absent in the reply is `stemClasses: undefined` in the outcome
 * ("this grammar cannot hold added stems"); present and empty stays an empty list. A malformed class fails the
 * whole reply.
 */
export function mapInventory(reply: ServeResult): Result<InventoryOutcome> {
  const { complete, stopReason, stemClasses } = reply;
  if (typeof complete !== "boolean") return bad("complete must be a boolean");
  const out: InventoryOutcome = {
    complete,
    ...(typeof stopReason === "string" ? { stopReason } : {}),
  };
  if (stemClasses === undefined || stemClasses === null) return { ok: true, value: out };
  if (!Array.isArray(stemClasses)) return bad("stemClasses must be a list");
  const list: StemClassEntry[] = [];
  for (const raw of stemClasses) {
    const c = mapClass(raw);
    if (!c) return bad("a stem class is malformed");
    list.push(c);
  }
  return { ok: true, value: { ...out, stemClasses: list } };
}

/**
 * Whether `pangloss --describe` (its JSON) says `inventory` answers `stemClasses`: `interfaces.serveOps.inventory`
 * lists it in `answer` and names its `stemClassFields`. A missing field is never read as a yes.
 */
export function describeHasStemClasses(describe: unknown): boolean {
  const inventory = (
    describe as { interfaces?: { serveOps?: { inventory?: Record<string, unknown> } } }
  )?.interfaces?.serveOps?.inventory;
  return (
    isObj(inventory) &&
    Array.isArray(inventory.answer) &&
    inventory.answer.includes("stemClasses") &&
    Array.isArray(inventory.stemClassFields)
  );
}

/** The signature the roots file and `stems` choices use for a class listed by `inventory`. */
export function stemClassSignature(c: StemClassEntry): ClassSignature {
  return {
    id: c.id,
    pos: c.pos,
    features: c.features,
    mpr: c.mpr,
    canonical_encoding: c.canonicalEncoding,
    entry_count: c.entryCount,
  };
}
