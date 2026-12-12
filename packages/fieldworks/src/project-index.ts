import { dirname, join } from "node:path";
import { type RawObject, readFwdata } from "./fwdata-reader.ts";
import { type LdmlInfo, readLdml } from "./ldml.ts";
import type {
  Allomorph,
  Entry,
  FwReference,
  FwText,
  Guide,
  GuideItem,
  IndexCounts,
  Msa,
  MultiStr,
  Paragraph,
  PartOfSpeech,
  Run,
  Sense,
  SpellingStatus,
  Wordform,
  WsId,
  WsInfo,
} from "./types.ts";

/** An entry and those of its MSAs a lookup matched. */
export interface MsaMatch {
  entryId: string;
  msaIds: string[];
}

export interface IndexOptions {
  /**
   * `<ProgramData>/SIL/WritingSystemRepository`, used when the project store lacks a tag.
   * Injected so tests and non-Windows hosts choose it.
   */
  repositoryDir?: string;
}

const CLASSES: ReadonlySet<string> = new Set([
  "LangProject",
  "LexEntry",
  "MoStemAllomorph",
  "MoAffixAllomorph",
  "MoAffixProcess",
  "MoMorphType",
  "LexSense",
  "MoStemMsa",
  "MoInflAffMsa",
  "MoDerivAffMsa",
  "MoUnclassifiedAffixMsa",
  "PartOfSpeech",
  "MoInflClass",
  "WfiWordform",
  "Text",
  "StText",
  "StTxtPara",
  "Segment",
  "CmPossibilityList",
  "CmPossibility",
  "CmCustomItem",
]);

/** The name of the custom list Motif keeps the Grammar Guide in (ADR 0005 D1). */
const GUIDE_LIST_NAME = "Grammar Guide";

interface RawPossibility {
  id: string;
  abbreviation: MultiStr;
  name: MultiStr;
  discussion?: string;
  subs: string[];
}
interface RawList {
  id: string;
  name: MultiStr;
  possibilities: string[];
}

interface MorphType {
  name: MultiStr;
  abbreviation: MultiStr;
  prefix?: string;
  postfix?: string;
}
interface RawEntry {
  id: string;
  citationForm?: MultiStr;
  homograph?: number;
  lexemeForm?: string;
  alternateForms: string[];
  senses: string[];
  entryRefs: string[];
}
interface RawAllomorph {
  id: string;
  form: MultiStr;
  morphType?: string;
  process?: { input: string[]; output: string[] };
}
interface RawSense {
  id: string;
  gloss: MultiStr;
  definition?: MultiStr;
  msa?: string;
}

const SPELLING: Record<string, SpellingStatus> = {
  "0": "undecided",
  "1": "correct",
  "2": "incorrect",
};

const nonEmpty = (m: MultiStr): MultiStr | undefined => (Object.keys(m).length ? m : undefined);

const fold = (s: string): string => s.normalize("NFC").trim().toLowerCase();

export class ProjectIndex {
  private readonly entries = new Map<string, RawEntry>();
  private readonly allomorphs = new Map<string, RawAllomorph>();
  private readonly morphTypes = new Map<string, MorphType>();
  private readonly senses = new Map<string, RawSense>();
  private readonly msas = new Map<string, Msa>();
  private readonly pos = new Map<string, PartOfSpeech & { parent?: string }>();
  private readonly msaOwner = new Map<string, string>();
  private readonly inflClassNames = new Set<string>();
  private readonly wordformList: Wordform[] = [];
  private readonly textObjs = new Map<string, { title: MultiStr; contents?: string }>();
  private readonly stTexts = new Map<string, string[]>();
  private readonly paras = new Map<string, Paragraph>();
  /** Segment guid to its paragraph and start offset. */
  private readonly segments = new Map<string, { para: string; begin: number }>();
  /** StText guid to the Text that owns it. */
  private readonly stTextOwner = new Map<string, string>();
  private readonly lists = new Map<string, RawList>();
  private readonly possibilities = new Map<string, RawPossibility>();
  private lang = {
    vern: [] as WsId[],
    analysis: [] as WsId[],
    curVern: [] as WsId[],
    curAnalysis: [] as WsId[],
  };
  private wsList: WsInfo[] = [];

  private readonly storeDir: string;
  private readonly opts: IndexOptions;

  private constructor(storeDir: string, opts: IndexOptions) {
    this.storeDir = storeDir;
    this.opts = opts;
  }

  /** Builds the index from a cached .fwdata (see `openProject`). Streams the file once. */
  static async build(cachedFwdata: string, opts: IndexOptions = {}): Promise<ProjectIndex> {
    const ix = new ProjectIndex(join(dirname(cachedFwdata), "WritingSystemStore"), opts);
    await readFwdata(cachedFwdata, CLASSES, (o) => ix.add(o));
    await ix.loadWs();
    return ix;
  }

  private add(o: RawObject): void {
    const f = (n: string) => o.fields.get(n);
    const refs = (n: string) => f(n)?.refs ?? [];
    const multi = (n: string): MultiStr => f(n)?.multi ?? {};
    switch (o.cls) {
      case "LangProject":
        this.lang = {
          vern: wsList(f("VernWss")),
          analysis: wsList(f("AnalysisWss")),
          curVern: wsList(f("CurVernWss")),
          curAnalysis: wsList(f("CurAnalysisWss")),
        };
        break;
      case "LexEntry": {
        const hn = f("HomographNumber")?.val;
        const cf = nonEmpty(multi("CitationForm"));
        this.entries.set(o.guid, {
          id: o.guid,
          ...(cf && { citationForm: cf }),
          ...(hn !== undefined && Number(hn) > 0 && { homograph: Number(hn) }),
          lexemeForm: refs("LexemeForm")[0],
          alternateForms: refs("AlternateForms"),
          senses: refs("Senses"),
          entryRefs: refs("EntryRefs"),
        });
        break;
      }
      case "MoStemAllomorph":
      case "MoAffixAllomorph":
      case "MoAffixProcess":
        this.allomorphs.set(o.guid, {
          id: o.guid,
          form: multi("Form"),
          morphType: refs("MorphType")[0],
          ...(o.cls === "MoAffixProcess" && {
            process: { input: refs("Input"), output: refs("Output") },
          }),
        });
        break;
      case "MoMorphType":
        this.morphTypes.set(o.guid, {
          name: multi("Name"),
          abbreviation: multi("Abbreviation"),
          prefix: f("Prefix")?.unis[0],
          postfix: f("Postfix")?.unis[0],
        });
        break;
      case "LexSense":
        this.senses.set(o.guid, {
          id: o.guid,
          gloss: multi("Gloss"),
          definition: nonEmpty(multi("Definition")),
          msa: refs("MorphoSyntaxAnalysis")[0],
        });
        break;
      case "MoStemMsa":
      case "MoInflAffMsa":
        if (o.ownerGuid) this.msaOwner.set(o.guid, o.ownerGuid);
        this.msas.set(o.guid, {
          id: o.guid,
          kind: o.cls === "MoStemMsa" ? "stem" : "inflectional",
          partOfSpeech: refs("PartOfSpeech")[0],
        });
        break;
      case "MoUnclassifiedAffixMsa":
        // Motif reads these too (FwdataLexicon.cs, kind affix): an affix whose category is not known.
        if (o.ownerGuid) this.msaOwner.set(o.guid, o.ownerGuid);
        this.msas.set(o.guid, { id: o.guid, kind: "affix" });
        break;
      case "MoDerivAffMsa":
        if (o.ownerGuid) this.msaOwner.set(o.guid, o.ownerGuid);
        this.msas.set(o.guid, {
          id: o.guid,
          kind: "derivational",
          fromPartOfSpeech: refs("FromPartOfSpeech")[0],
          toPartOfSpeech: refs("ToPartOfSpeech")[0],
        });
        break;
      case "PartOfSpeech":
        this.pos.set(o.guid, {
          id: o.guid,
          name: multi("Name"),
          abbreviation: multi("Abbreviation"),
          ...(o.ownerGuid && { parent: o.ownerGuid }),
        });
        break;
      case "MoInflClass":
        for (const n of [
          ...Object.values(multi("Name")),
          ...Object.values(multi("Abbreviation")),
        ]) {
          this.inflClassNames.add(fold(n));
        }
        break;
      case "WfiWordform":
        this.wordformList.push({
          id: o.guid,
          form: multi("Form"),
          spellingStatus: SPELLING[f("SpellingStatus")?.val ?? "0"] ?? "unknown",
        });
        break;
      case "Text":
        this.textObjs.set(o.guid, { title: multi("Name"), contents: refs("Contents")[0] });
        break;
      case "StText":
        this.stTexts.set(o.guid, refs("Paragraphs"));
        if (o.ownerGuid) this.stTextOwner.set(o.guid, o.ownerGuid);
        break;
      case "StTxtPara": {
        const { namedStyle, ...rest } = f("StyleRules")?.prop ?? {};
        this.paras.set(o.guid, {
          id: o.guid,
          runs: f("Contents")?.runs ?? [],
          ...(namedStyle && { style: namedStyle }),
          ...(Object.keys(rest).length && { props: rest }),
        });
        break;
      }
      case "Segment":
        if (o.ownerGuid) {
          this.segments.set(o.guid, {
            para: o.ownerGuid,
            begin: Number.parseInt(f("BeginOffset")?.val ?? "0", 10) || 0,
          });
        }
        break;
      case "CmPossibilityList":
        this.lists.set(o.guid, {
          id: o.guid,
          name: multi("Name"),
          possibilities: refs("Possibilities"),
        });
        break;
      case "CmPossibility":
      case "CmCustomItem":
        this.possibilities.set(o.guid, {
          id: o.guid,
          abbreviation: multi("Abbreviation"),
          name: multi("Name"),
          discussion: refs("Discussion")[0],
          subs: refs("SubPossibilities"),
        });
        break;
    }
  }

  counts(): IndexCounts {
    return {
      entries: this.entries.size,
      senses: this.senses.size,
      allomorphs: this.allomorphs.size,
      msas: this.msas.size,
      partsOfSpeech: this.pos.size,
      morphTypes: this.morphTypes.size,
      wordforms: this.wordformList.length,
      texts: this.textObjs.size,
      paragraphs: this.paras.size,
    };
  }

  entryIds(): string[] {
    return [...this.entries.keys()];
  }

  /** Analysis writing systems in LibLCM's order: current, the other analysis ones, then English. */
  private analysisOrder(): WsId[] {
    const order = [...this.lang.curAnalysis];
    for (const ws of this.lang.analysis) if (!order.includes(ws)) order.push(ws);
    if (!order.includes("en")) order.push("en");
    return order;
  }

  /** The text in the first writing system of `order` that has any; `***` and blank are none (as Motif's GlossOf). */
  private firstIn(m: MultiStr | undefined, order: WsId[]): string | undefined {
    for (const ws of order) {
      const t = m?.[ws];
      if (t) return t.trim() === "" || t === "***" ? undefined : t;
    }
    return undefined;
  }

  /** The MSAs each entry owns, in file order. */
  private entryMsas(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [id, owner] of this.msaOwner) {
      if (!this.entries.has(owner)) continue;
      const list = out.get(owner);
      if (list) list.push(id);
      else out.set(owner, [id]);
    }
    return out;
  }

  /** The sense Motif reads an MSA's gloss from: the one linked to it, else the entry's first. */
  private senseOf(entry: RawEntry, msaId: string): RawSense | undefined {
    const own = entry.senses.flatMap((sid) => this.senses.get(sid) ?? []);
    return own.find((s) => s.msa?.toLowerCase() === msaId.toLowerCase()) ?? own[0];
  }

  #formOwners: Map<string, string> | undefined;

  /**
   * The entry whose lexeme form or an alternate form is this MoForm (case-insensitive guid), as an untraced parse
   * names a morph by its form; undefined when no entry owns it.
   */
  entryOfForm(formId: string): string | undefined {
    if (!this.#formOwners) {
      const owners = new Map<string, string>();
      for (const e of this.entries.values())
        for (const f of [e.lexemeForm, ...e.alternateForms])
          if (f) owners.set(f.toLowerCase(), e.id);
      this.#formOwners = owners;
    }
    return this.#formOwners.get(formId.toLowerCase());
  }

  /**
   * The analyses (MSAs) whose gloss equals `gloss` (NFC, ignoring case), as Motif's class token does:
   * the gloss of the sense linked to the MSA, in the first analysis writing system that has one.
   * Grouped by entry, in file order.
   */
  msasByGloss(gloss: string): MsaMatch[] {
    const want = fold(gloss);
    if (want === "") return [];
    const order = this.analysisOrder();
    return this.matchMsas((entry, msaId) => {
      const sense = this.senseOf(entry, msaId);
      const g = sense && this.firstIn(sense.gloss, order);
      return g !== undefined && fold(g) === want;
    });
  }

  /**
   * The stem MSAs whose category, or any category above it, has this name or abbreviation (NFC,
   * ignoring case), as Motif's `root.class:` does; the names are read in the first analysis writing
   * system that has one. A stem with no category matches none.
   */
  stemMsasByCategory(category: string): MsaMatch[] {
    const want = fold(category);
    if (want === "") return [];
    const order = this.analysisOrder();
    return this.matchMsas((_entry, msaId) => {
      const msa = this.msas.get(msaId);
      if (msa?.kind !== "stem") return false;
      const seen = new Set<string>();
      for (let at = msa.partOfSpeech; at && !seen.has(at); at = this.pos.get(at)?.parent) {
        seen.add(at);
        const pos = this.pos.get(at);
        if (!pos) break;
        const names = [this.firstIn(pos.name, order), this.firstIn(pos.abbreviation, order)];
        if (names.some((n) => n !== undefined && fold(n) === want)) return true;
      }
      return false;
    });
  }

  private matchMsas(test: (entry: RawEntry, msaId: string) => boolean): MsaMatch[] {
    const out: MsaMatch[] = [];
    for (const [entryId, msaIds] of this.entryMsas()) {
      const entry = this.entries.get(entryId) as RawEntry;
      const hit = msaIds.filter((m) => test(entry, m));
      if (hit.length > 0) out.push({ entryId, msaIds: hit });
    }
    return out;
  }

  /**
   * The other meanings a bare token has in Motif's morph query besides a gloss: a morph kind (stem,
   * derivational, inflectional, affix) or an inflection class's name or abbreviation.
   */
  classToken(token: string): "kind" | "inflection-class" | undefined {
    const t = fold(token);
    if (["stem", "derivational", "inflectional", "affix"].includes(t)) return "kind";
    return this.inflClassNames.has(t) ? "inflection-class" : undefined;
  }

  msa(id: string): Msa | undefined {
    return this.msas.get(id);
  }

  partOfSpeech(id: string): PartOfSpeech | undefined {
    const p = this.pos.get(id);
    if (!p) return undefined;
    const { parent: _parent, ...rest } = p;
    return rest;
  }

  /**
   * FLEx headword rule (analysis.md F2): citation form, else lexeme form, per writing system,
   * wrapped in the lexeme form's morph-type markers, then the homograph number when above zero.
   * A marker already present in the stored form is not doubled (circumfix citation forms).
   */
  entry(id: string): Entry | undefined {
    const e = this.entries.get(id);
    if (!e) return undefined;
    const lex = e.lexemeForm ? this.allomorphs.get(e.lexemeForm) : undefined;
    const lexType = lex?.morphType ? this.morphTypes.get(lex.morphType) : undefined;
    const lexemeForm = lex?.form ?? {};
    const base: MultiStr = { ...lexemeForm, ...e.citationForm };
    const headword: MultiStr = {};
    for (const [ws, form] of Object.entries(base)) {
      let h = form;
      const pre = lexType?.prefix;
      const post = lexType?.postfix;
      if (pre && !h.startsWith(pre)) h = pre + h;
      if (post && !h.endsWith(post)) h += post;
      headword[ws] = e.homograph ? h + e.homograph : h;
    }
    const allomorphs: Allomorph[] = [];
    for (const aid of [e.lexemeForm, ...e.alternateForms]) {
      const a = aid ? this.allomorphs.get(aid) : undefined;
      if (a) allomorphs.push(this.toAllomorph(a));
    }
    const senses: Sense[] = [];
    for (const sid of e.senses) {
      const s = this.senses.get(sid);
      if (s) senses.push(this.toSense(s));
    }
    return {
      id: e.id,
      headword,
      ...(e.citationForm && { citationForm: e.citationForm }),
      lexemeForm,
      morphType: lexType?.name ?? {},
      ...(e.homograph && { homograph: e.homograph }),
      allomorphs,
      senses,
      entryRefs: e.entryRefs,
    };
  }

  private toAllomorph(a: RawAllomorph): Allomorph {
    const t = a.morphType ? this.morphTypes.get(a.morphType) : undefined;
    const markers =
      t && (t.prefix || t.postfix) ? { prefix: t.prefix, postfix: t.postfix } : undefined;
    return {
      id: a.id,
      form: a.form,
      morphType: t?.name ?? {},
      ...(markers && {
        markers: {
          ...(markers.prefix && { prefix: markers.prefix }),
          ...(markers.postfix && { postfix: markers.postfix }),
        },
      }),
      ...(a.process && { process: a.process }),
    };
  }

  private toSense(s: RawSense): Sense {
    const msa = s.msa ? this.msas.get(s.msa) : undefined;
    // Derivational affixes show the category they produce.
    const posId = msa?.partOfSpeech ?? msa?.toPartOfSpeech;
    const pos = posId ? this.pos.get(posId) : undefined;
    return {
      id: s.id,
      gloss: s.gloss,
      ...(s.definition && { definition: s.definition }),
      ...(pos && { posAbbr: pos.abbreviation, posName: pos.name }),
      ...(s.msa && { msaId: s.msa }),
    };
  }

  wordforms(): Wordform[] {
    return this.wordformList;
  }

  private refTargets: Map<string, { kind: string; id: string }> | undefined;
  /** Lower-case guid to what it names, built once on first use so a lookup is O(1). */
  private referenceTargets(): Map<string, { kind: string; id: string }> {
    if (!this.refTargets) {
      const m = new Map<string, { kind: string; id: string }>();
      for (const id of this.textObjs.keys()) m.set(id.toLowerCase(), { kind: "text", id });
      for (const id of this.paras.keys()) m.set(id.toLowerCase(), { kind: "paragraph", id });
      for (const id of this.segments.keys()) m.set(id.toLowerCase(), { kind: "segment", id });
      this.refTargets = m;
    }
    return this.refTargets;
  }

  /**
   * What a Guide link's guid names in a text, read only: a Text (its first `maxParagraphs` paragraphs), one
   * paragraph, or one segment of a paragraph. Undefined for any other object.
   */
  resolveReference(guid: string, maxParagraphs = 5): FwReference | undefined {
    const target = this.referenceTargets().get(guid.toLowerCase());
    const find = <T>(m: Map<string, T>, kind: string): [string, T] | undefined => {
      const id = target?.kind === kind ? target.id : undefined;
      const v = id === undefined ? undefined : m.get(id);
      return id !== undefined && v !== undefined ? [id, v] : undefined;
    };
    const textOf = (stText: string | undefined) => {
      const owner = stText && this.stTextOwner.get(stText);
      const text = owner ? this.textObjs.get(owner) : undefined;
      return owner && text ? { id: owner, title: text.title, stText: stText as string } : undefined;
    };
    const stOfPara = (para: string) => {
      for (const [st, ps] of this.stTexts) if (ps.includes(para)) return st;
      return undefined;
    };
    const text = find(this.textObjs, "text");
    if (text) {
      const all = (text[1].contents && this.stTexts.get(text[1].contents)) || [];
      const shown = all.slice(0, maxParagraphs).flatMap((id) => this.paras.get(id) ?? []);
      return {
        guid: text[0],
        kind: "text",
        textId: text[0],
        textTitle: text[1].title,
        paragraphs: shown,
        omitted: Math.max(0, all.length - maxParagraphs),
      };
    }
    const para = find(this.paras, "paragraph");
    if (para) {
      const t = textOf(stOfPara(para[0]));
      if (!t) return undefined;
      return {
        guid: para[0],
        kind: "paragraph",
        textId: t.id,
        textTitle: t.title,
        paragraphNumber: (this.stTexts.get(t.stText) ?? []).indexOf(para[0]) + 1,
        paragraphs: [para[1]],
        omitted: 0,
      };
    }
    const seg = find(this.segments, "segment");
    if (seg) {
      const p = this.paras.get(seg[1].para);
      const t = textOf(stOfPara(seg[1].para));
      if (!p || !t) return undefined;
      const begins = [...this.segments.values()]
        .filter((x) => x.para === seg[1].para)
        .map((x) => x.begin)
        .sort((a, b) => a - b);
      const at = begins.indexOf(seg[1].begin);
      const end = begins[at + 1] ?? Number.POSITIVE_INFINITY;
      return {
        guid: seg[0],
        kind: "segment",
        textId: t.id,
        textTitle: t.title,
        paragraphNumber: (this.stTexts.get(t.stText) ?? []).indexOf(seg[1].para) + 1,
        segmentNumber: at + 1,
        paragraphs: [{ ...p, runs: sliceRuns(p.runs, seg[1].begin, end) }],
        omitted: 0,
      };
    }
    return undefined;
  }

  texts(): FwText[] {
    const out: FwText[] = [];
    for (const [id, t] of this.textObjs) {
      const paragraphs: Paragraph[] = [];
      for (const pid of (t.contents && this.stTexts.get(t.contents)) || []) {
        const p = this.paras.get(pid);
        if (p) paragraphs.push(p);
      }
      out.push({ id, title: t.title, paragraphs });
    }
    return out;
  }

  /**
   * The Grammar Guide, read-only (L12): the possibility list named "Grammar Guide", its items depth-first,
   * each with its Discussion paragraphs. Undefined when the project has no such list.
   */
  guide(): Guide | undefined {
    const list = [...this.lists.values()].find((l) =>
      Object.values(l.name).some((n) => n.trim() === GUIDE_LIST_NAME),
    );
    if (!list) return undefined;
    const items: GuideItem[] = [];
    const seen = new Set<string>();
    const visit = (id: string, depth: number, parentId?: string) => {
      const p = this.possibilities.get(id);
      if (!p || seen.has(id)) return;
      seen.add(id);
      const paragraphs: Paragraph[] = [];
      for (const pid of (p.discussion && this.stTexts.get(p.discussion)) || []) {
        const para = this.paras.get(pid);
        if (para) paragraphs.push(para);
      }
      items.push({
        id,
        abbreviation: firstValue(p.abbreviation),
        name: p.name,
        depth,
        ...(parentId && { parentId }),
        paragraphs,
      });
      for (const sub of p.subs) visit(sub, depth + 1, id);
    };
    for (const id of list.possibilities) visit(id, 1);
    return { listId: list.id, name: list.name, items };
  }

  /** Load problems a user should see: writing systems whose LDML could not be read. */
  problems(): string[] {
    return this.ws().flatMap((w) => (w.ldmlProblem ? [w.ldmlProblem] : []));
  }

  /** Vernacular then analysis writing systems, in project order, with LDML facts. */
  ws(): WsInfo[] {
    return this.wsList;
  }

  private async loadWs(): Promise<void> {
    const out: WsInfo[] = [];
    const add = async (kind: "vern" | "analysis", ids: WsId[], cur: WsId[]) => {
      for (const id of ids) {
        const { info, source, problem } = await this.loadLdml(id);
        out.push({
          id,
          kind,
          rtl: info?.rtl ?? false,
          ...(info?.fontFamily && { fontFamily: info.fontFamily }),
          isDefault: cur[0] === id,
          ...(info?.exemplar && { exemplar: info.exemplar }),
          ...(info?.auxiliary && { auxiliary: info.auxiliary }),
          ...(info?.punctuation && { punctuation: info.punctuation }),
          ldml: source,
          ...(problem && { ldmlProblem: problem }),
        });
      }
    };
    await add("vern", this.lang.vern, this.lang.curVern);
    await add("analysis", this.lang.analysis, this.lang.curAnalysis);
    this.wsList = out;
  }

  private async loadLdml(
    tag: WsId,
  ): Promise<{ info?: LdmlInfo; source: WsInfo["ldml"]; problem?: string }> {
    // The tag comes from the project file; never let it leave the store directory.
    if (!SAFE_WS_TAG.test(tag)) return { source: "none" };
    // A bad LDML costs that writing system its font and exemplars, not the whole project.
    const read = async (dir: string): Promise<LdmlInfo | undefined | Error> => {
      try {
        return await readLdml(join(dir, `${tag}.ldml`));
      } catch (e) {
        return e instanceof Error ? e : new Error(String(e));
      }
    };
    const project = await read(this.storeDir);
    if (project instanceof Error)
      return { source: "none", problem: `${tag}.ldml: ${project.message}` };
    if (project) return { info: project, source: "project" };
    if (this.opts.repositoryDir) {
      const repo = await read(this.opts.repositoryDir);
      if (repo instanceof Error) return { source: "none", problem: `${tag}.ldml: ${repo.message}` };
      if (repo) return { info: repo, source: "repository" };
    }
    return { source: "none" };
  }
}

/** BCP 47 tags as FieldWorks writes them: letters, digits, hyphens. No path separators or dots. */
const SAFE_WS_TAG = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * FieldWorks stores each ws list as ONE `<Uni>` with space-separated ids ("seh seh-fonipa-x-etic",
 * seen in Sena, Lex Training Sample, Indonesian, swh). Splitting every `<Uni>` also accepts one id per
 * `<Uni>`.
 */
function wsList(field: { unis: string[] } | undefined): WsId[] {
  return (field?.unis ?? []).flatMap((u) => u.split(/\s+/).filter(Boolean));
}

const firstValue = (m: MultiStr): string => Object.values(m)[0] ?? "";

/** The runs' text from `begin` to `end` (UTF-16 offsets into the paragraph), each run keeping its writing system and attributes. */
export function sliceRuns(runs: Run[], begin: number, end: number): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const from = Math.max(begin, at);
    const to = Math.min(end, at + r.text.length);
    if (to > from) out.push({ ...r, text: r.text.slice(from - at, to - at) });
    at += r.text.length;
  }
  return out;
}
