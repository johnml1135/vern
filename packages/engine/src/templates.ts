import { isObj, optString, optStringArray } from "./internal/util.ts";
import { isCanonicalFeature } from "./inventory.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  Result,
  SlotZone,
  TemplateAffix,
  TemplateEntry,
  TemplatePos,
  TemplateSlot,
  TemplatesOutcome,
} from "./types.ts";

const ZONES = new Set<SlotZone>(["prefix", "suffix", "unspecified"]);

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `templates: ${message}` },
});

function mapPos(raw: unknown): TemplatePos | undefined {
  if (!isObj(raw) || typeof raw.abbreviation !== "string") return undefined;
  const guid = optString(raw.guid);
  const name = optString(raw.name);
  if (guid === null || name === null) return undefined;
  return {
    abbreviation: raw.abbreviation,
    ...(guid !== undefined ? { guid } : {}),
    ...(name !== undefined ? { name } : {}),
  };
}

function mapAffix(raw: unknown): TemplateAffix | undefined {
  if (!isObj(raw) || typeof raw.ruleId !== "string") return undefined;
  const forms = optStringArray(raw.forms);
  if (!forms) return undefined;
  if (!Array.isArray(raw.features) || !raw.features.every(isCanonicalFeature)) return undefined;
  const entryGuid = optString(raw.entryGuid);
  const senseGuid = optString(raw.senseGuid);
  const msaGuid = optString(raw.msaGuid);
  const gloss = optString(raw.gloss);
  if (entryGuid === null || senseGuid === null || msaGuid === null || gloss === null)
    return undefined;
  return {
    ruleId: raw.ruleId,
    forms,
    features: raw.features,
    ...(entryGuid !== undefined ? { entryGuid } : {}),
    ...(senseGuid !== undefined ? { senseGuid } : {}),
    ...(msaGuid !== undefined ? { msaGuid } : {}),
    ...(gloss !== undefined ? { gloss } : {}),
  };
}

function mapSlot(raw: unknown): TemplateSlot | undefined {
  if (
    !isObj(raw) ||
    typeof raw.name !== "string" ||
    typeof raw.optional !== "boolean" ||
    typeof raw.zone !== "string" ||
    !ZONES.has(raw.zone as SlotZone) ||
    !Array.isArray(raw.affixes)
  )
    return undefined;
  const guid = optString(raw.guid);
  if (guid === null) return undefined;
  const affixes: TemplateAffix[] = [];
  for (const a of raw.affixes) {
    const mapped = mapAffix(a);
    if (!mapped) return undefined;
    affixes.push(mapped);
  }
  return {
    name: raw.name,
    optional: raw.optional,
    zone: raw.zone as SlotZone,
    affixes,
    ...(guid !== undefined ? { guid } : {}),
  };
}

function mapTemplate(raw: unknown): TemplateEntry | undefined {
  if (
    !isObj(raw) ||
    typeof raw.name !== "string" ||
    typeof raw.final !== "boolean" ||
    !Array.isArray(raw.slots)
  )
    return undefined;
  const guid = optString(raw.guid);
  if (guid === null) return undefined;
  const slots: TemplateSlot[] = [];
  for (const s of raw.slots) {
    const mapped = mapSlot(s);
    if (!mapped) return undefined;
    slots.push(mapped);
  }
  return {
    name: raw.name,
    final: raw.final,
    slots,
    ...(guid !== undefined ? { guid } : {}),
  };
}

/** Maps a serve `templates` reply (`PanGloss #1309`, v0.46.0). */
export function mapTemplates(reply: ServeResult): Result<TemplatesOutcome> {
  let pos: TemplatePos | undefined;
  if (reply.pos !== undefined && reply.pos !== null) {
    pos = mapPos(reply.pos);
    if (!pos) return bad("pos is malformed");
  }
  if (!Array.isArray(reply.templates)) return bad("templates must be a list");
  const templates: TemplateEntry[] = [];
  for (const t of reply.templates) {
    const mapped = mapTemplate(t);
    if (!mapped) return bad("a template entry is malformed");
    templates.push(mapped);
  }
  return {
    ok: true,
    value: {
      ...(pos ? { pos } : {}),
      templates,
    },
  };
}
