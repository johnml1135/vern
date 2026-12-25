import type { PanGlossEngine } from "../src/index.ts";

/** Entries that own each form a stand-in engine has shown, so a test lexicon can answer `entryOfForm`. */
const owners = new Map<string, string>();
export const entryOfForm = (formId: string): string | undefined => owners.get(formId.toLowerCase());

/**
 * `readings` for a stand-in whose `analyze` knows the words: the traced morphs' form, MSA and inflection type ids,
 * remembering which entry owns each form (`entryOfForm`). What the untraced serve answers, from recorded traces.
 */
export function readingsFrom(engine: Pick<PanGlossEngine, "analyze">): {
  readings: PanGlossEngine["readings"];
} {
  return {
    async readings(word, opts) {
      const r = await engine.analyze(word, {
        detail: "full",
        ...(opts?.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      if (!r.ok) return r;
      for (const a of r.value.analyses)
        for (const m of a.morphs) owners.set(m.formId.toLowerCase(), m.entryId);
      return {
        ok: true,
        value: {
          word,
          status: r.value.status,
          capped: r.value.capped,
          unavailable: 0,
          ...(r.value.form !== undefined ? { form: r.value.form } : {}),
          readings: r.value.analyses.map((a) =>
            a.morphs.map((m) => ({
              form: m.formId,
              msa: m.msaId,
              ...(m.inflTypeId ? { inflType: m.inflTypeId } : {}),
            })),
          ),
        },
      };
    },
  };
}
