import {
  type FeatureAbbreviations,
  type GenerateMsaClass,
  type GenerateOutcome,
  type PanGlossEngine,
  type Result,
  supportsOp,
  type TemplatesOutcome,
  type WorkspaceWords,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { WsInfo } from "@vern/fieldworks/types";
import type { BuildWordMorpheme, BuildWordState } from "@vern/ui/host";

const MAX_ATTESTED_WORDS = 20_000;
const MAX_ATTESTED_BYTES = 500_000;

export interface BuildWordControllerDeps {
  hasProject: () => boolean;
  projectKey: () => string | undefined;
  ws: () => WsInfo[] | undefined;
  engine: () => Promise<Result<PanGlossEngine>>;
  index: () => ProjectIndex | undefined;
  warmAttestedWords: () => string[] | undefined;
  showFullFeatureNames: () => boolean;
  changed: () => void;
}

/** Resolves a FieldWorks MSA class from `ProjectIndex.msas`, falling back cleanly when unavailable. */
export function resolveMsaClass(
  index: ProjectIndex | undefined,
  msaGuid: string,
  fallback: GenerateMsaClass,
): GenerateMsaClass {
  const msa = index?.msa(msaGuid);
  if (!msa) return fallback;
  switch (msa.kind) {
    case "stem":
      return "MoStemMsa";
    case "inflectional":
      return "MoInflAffMsa";
    case "derivational":
      return "MoDerivAffMsa";
    case "affix":
      return "MoUnclassifiedAffixMsa";
  }
}

/**
 * Extracts a bounded `attestedWords` array from an already-warm `WorkspaceWords` scan
 * without triggering a cold workspace walk.
 */
export function collectWarmAttestedWords(
  scan: WorkspaceWords | undefined,
  project: string | undefined,
): string[] | undefined {
  if (!scan) return undefined;
  const groups = project ? scan.groups.filter((g) => g.project === project) : scan.groups;
  const source = groups.length > 0 ? groups : scan.groups;
  const ranked: [string, number][] = [];
  for (const g of source) {
    for (const [word, occ] of g.wordforms) {
      ranked.push([word, occ.count]);
    }
  }
  if (ranked.length === 0) return undefined;
  ranked.sort((a, b) => b[1] - a[1]);
  const out: string[] = [];
  let bytes = 0;
  for (const [word] of ranked) {
    if (out.length >= MAX_ATTESTED_WORDS) break;
    const len = Buffer.byteLength(word) + 4;
    if (bytes + len > MAX_ATTESTED_BYTES) break;
    out.push(word);
    bytes += len;
  }
  return out;
}

/**
 * Stateful, VS-Code-free model for Build a Word (`vern#292`): loads `templates(root.category)` and
 * runs `generate` on every root/affix change, mapping PanGloss's LIFO trail indices back to chips.
 */
export class BuildWordController {
  readonly #deps: BuildWordControllerDeps;
  #root: BuildWordMorpheme | undefined;
  #affixes: BuildWordMorpheme[] = [];
  #templates: TemplatesOutcome | undefined;
  #templatesError: string | undefined;
  #outcome: GenerateOutcome | undefined;
  #itemToChip: number[] | undefined;
  #generating = false;
  #error: string | undefined;
  #availability: BuildWordState["availability"] = "ready";
  #resetKey = 0;
  #inflight: AbortController | undefined;
  #runSeq = 0;
  #cachedAbbrs:
    | { projectKey: string; featureAbbreviations: FeatureAbbreviations | undefined }
    | undefined;
  #cachedTemplates = new Map<string, TemplatesOutcome>();
  #templatesProjectKey: string | undefined;
  /** The project copy the root and affixes were chosen under. */
  #chosenFor: string | undefined;

  constructor(deps: BuildWordControllerDeps) {
    this.#deps = deps;
  }

  state(): BuildWordState {
    if (!this.#deps.hasProject()) {
      return {
        availability: "no-project",
        affixes: [],
        resetKey: this.#resetKey,
        showFullFeatureNames: this.#deps.showFullFeatureNames(),
      };
    }
    const projectKey = this.#deps.projectKey();
    const ws = this.#deps.ws();
    const abbrs =
      projectKey && this.#cachedAbbrs?.projectKey === projectKey
        ? this.#cachedAbbrs.featureAbbreviations
        : undefined;
    return {
      availability: this.#availability,
      ...(projectKey ? { project: projectKey } : {}),
      ...(ws ? { ws } : {}),
      ...(this.#root ? { root: this.#root } : {}),
      affixes: this.#affixes,
      ...(this.#templates ? { templates: this.#templates } : {}),
      ...(this.#templatesError ? { templatesError: this.#templatesError } : {}),
      ...(this.#outcome ? { outcome: this.#outcome } : {}),
      ...(this.#itemToChip ? { itemToChip: this.#itemToChip } : {}),
      generating: this.#generating,
      ...(this.#error ? { error: this.#error } : {}),
      ...(abbrs ? { featureAbbreviations: abbrs } : {}),
      showFullFeatureNames: this.#deps.showFullFeatureNames(),
      resetKey: this.#resetKey,
    };
  }

  /**
   * The project was picked, closed or reloaded. The same copy of the same project (picked again, or an added project
   * reloaded) leaves the half-built word as it is (#644).
   */
  projectChanged(): void {
    const key = this.#deps.projectKey();
    if (key === undefined || key !== this.#chosenFor) this.reset();
  }

  refreshSettings(): void {
    this.#deps.changed();
  }

  reset(): void {
    this.#inflight?.abort();
    this.#inflight = undefined;
    this.#runSeq++;
    this.#root = undefined;
    this.#affixes = [];
    this.#templates = undefined;
    this.#templatesError = undefined;
    this.#outcome = undefined;
    this.#itemToChip = undefined;
    this.#generating = false;
    this.#error = undefined;
    this.#availability = "ready";
    this.#cachedAbbrs = undefined;
    this.#cachedTemplates.clear();
    this.#templatesProjectKey = undefined;
    this.#resetKey += 1;
    this.#deps.changed();
  }

  async setRoot(root: BuildWordMorpheme | undefined): Promise<void> {
    this.#inflight?.abort();
    this.#inflight = undefined;
    const seq = ++this.#runSeq;
    this.#chosenFor = this.#deps.projectKey();

    this.#affixes = [];
    this.#templates = undefined;
    this.#templatesError = undefined;
    this.#outcome = undefined;
    this.#itemToChip = undefined;
    this.#error = undefined;

    if (!root) {
      this.#root = undefined;
      this.#generating = false;
      this.#deps.changed();
      return;
    }

    const index = this.#deps.index();
    this.#root = {
      ...root,
      msaClass: "MoStemMsa",
    };
    this.#generating = true;
    this.#deps.changed();

    const ac = new AbortController();
    this.#inflight = ac;

    try {
      const engRes = await this.#deps.engine();
      if (seq !== this.#runSeq || ac.signal.aborted) return;
      if (!engRes.ok) {
        this.#generating = false;
        this.#error = engRes.error.message;
        this.#deps.changed();
        return;
      }
      const engine = engRes.value;
      if (typeof engine.generate !== "function" || !supportsOp(engine, "generate")) {
        this.#generating = false;
        this.#availability = "no-generate";
        this.#deps.changed();
        return;
      }
      this.#availability = "ready";

      const projectKey = this.#deps.projectKey();
      if (projectKey !== this.#templatesProjectKey) {
        this.#cachedTemplates.clear();
        this.#templatesProjectKey = projectKey;
      }

      // Load featureAbbreviations once per project copy
      if (
        projectKey &&
        this.#cachedAbbrs?.projectKey !== projectKey &&
        supportsOp(engine, "inventory")
      ) {
        const inv = await engine.inventory({ signal: ac.signal });
        if (seq !== this.#runSeq || ac.signal.aborted) return;
        if (inv.ok) {
          this.#cachedAbbrs = {
            projectKey,
            featureAbbreviations: inv.value.featureAbbreviations,
          };
        }
      }

      // Load templates for root.category (cached per projectKey + pos; coerce "" -> undefined)
      const pos = this.#root.category || undefined;
      const cacheKey = pos ?? "";
      const cachedTmpl = this.#cachedTemplates.get(cacheKey);
      if (cachedTmpl) {
        this.#templates = cachedTmpl;
      } else if (typeof engine.templates === "function" && supportsOp(engine, "templates")) {
        const tmpls = await engine.templates(pos, { signal: ac.signal });
        if (seq !== this.#runSeq || ac.signal.aborted) return;
        if (tmpls.ok) {
          this.#cachedTemplates.set(cacheKey, tmpls.value);
          this.#templates = tmpls.value;
        } else {
          this.#templatesError = tmpls.error.message;
        }
      }

      await this.#runGenerate(engine, index, seq, ac.signal);
    } catch (err) {
      if (seq !== this.#runSeq || ac.signal.aborted) return;
      this.#generating = false;
      this.#error = err instanceof Error ? err.message : String(err);
      this.#deps.changed();
    }
  }

  async setAffixes(affixes: BuildWordMorpheme[]): Promise<void> {
    this.#inflight?.abort();
    this.#inflight = undefined;
    const seq = ++this.#runSeq;

    const index = this.#deps.index();
    this.#affixes = affixes.map((a) => ({
      ...a,
      msaClass: a.msaClass ?? resolveMsaClass(index, a.msaGuid, "MoInflAffMsa"),
    }));
    this.#error = undefined;

    if (!this.#root) {
      this.#outcome = undefined;
      this.#generating = false;
      this.#deps.changed();
      return;
    }

    this.#generating = true;
    this.#deps.changed();

    const ac = new AbortController();
    this.#inflight = ac;

    try {
      const engRes = await this.#deps.engine();
      if (seq !== this.#runSeq || ac.signal.aborted) return;
      if (!engRes.ok) {
        this.#generating = false;
        this.#error = engRes.error.message;
        this.#deps.changed();
        return;
      }
      const engine = engRes.value;
      if (typeof engine.generate !== "function" || !supportsOp(engine, "generate")) {
        this.#generating = false;
        this.#availability = "no-generate";
        this.#deps.changed();
        return;
      }

      await this.#runGenerate(engine, index, seq, ac.signal);
    } catch (err) {
      if (seq !== this.#runSeq || ac.signal.aborted) return;
      this.#generating = false;
      this.#error = err instanceof Error ? err.message : String(err);
      this.#deps.changed();
    }
  }

  async #runGenerate(
    engine: PanGlossEngine,
    index: ProjectIndex | undefined,
    seq: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.#root || typeof engine.generate !== "function") {
      this.#generating = false;
      this.#deps.changed();
      return;
    }

    // PanGloss `generate` pops `request.morphemes` from the end (`trail.len() - 1` down to `0`),
    // so reverse inner-to-outer affix chips into PanGloss's outermost-to-innermost order.
    const reversed = [...this.#affixes].reverse();
    const itemToChip = [-1, ...reversed.map((_, idx) => this.#affixes.length - 1 - idx)];
    const attestedWords = this.#deps.warmAttestedWords();

    try {
      const res = await engine.generate(
        {
          root: {
            entryGuid: this.#root.entryGuid,
            msaGuid: this.#root.msaGuid,
            msaClass: "MoStemMsa",
          },
          morphemes: reversed.map((a) => ({
            entryGuid: a.entryGuid,
            msaGuid: a.msaGuid,
            msaClass: a.msaClass ?? resolveMsaClass(index, a.msaGuid, "MoInflAffMsa"),
          })),
          trace: true,
          ...(attestedWords && attestedWords.length > 0 ? { attestedWords } : {}),
        },
        { signal },
      );

      if (seq !== this.#runSeq || signal.aborted) return;
      this.#generating = false;
      if (res.ok) {
        this.#outcome = res.value;
        this.#itemToChip = itemToChip;
        this.#error = undefined;
      } else {
        this.#outcome = undefined;
        this.#itemToChip = undefined;
        this.#error = res.error.message;
      }
      this.#deps.changed();
    } catch (err) {
      if (seq !== this.#runSeq || signal.aborted) return;
      this.#generating = false;
      this.#outcome = undefined;
      this.#itemToChip = undefined;
      this.#error = err instanceof Error ? err.message : String(err);
      this.#deps.changed();
    }
  }
}
