# Analysis view and morpheme-entry hover (vern research round 1, 2026-12-07)

(Saved by the lead from the agent's hand-back; its Write call was refused.)

> **Status 2026-12-11 (dense FieldWorks-style view, owner decision).** The hover and the panel both draw FLEx's interlinear rows (Word, Morphemes, Lex. Entries, Lex. Gloss, Lex. Gram. Info.), one column per morpheme, from one pure model, `interlinearOf` / `interlinearModels` in `packages/ui/src/interlinear.ts` (tested in `interlinear.test.ts`). A row no morph has data for is left out. "Word Gloss" and "Word Cat." are not drawn: trace details carry no per-word gloss or category, and no value is invented. The panel has one real tab per analysis (A1, A2, ...). The hover (`packages/vscode/src/hover-text.ts`, `hoverHtml`) stacks the first 5 analyses as compact tables under the same headings, then "+N more" and an "Open in panel" link. It is one line of HTML with no blank line, with `supportHtml` and a trusted command, and only markup VS Code's hover sanitiser keeps (tables, b, i, a, span with `color` only; no class, `dir` or layout style; `hover-allowlist.ts` is a test copy of its allow-list). Colour is a bonus: a build that strips it still shows every row in plain text. A right-to-left form is wrapped in a Unicode isolate because `dir` is stripped. Lex. gloss and gram. info. cells show what the parse chose (`Morph.gloss`, `Morph.category`); the Lex. Entries row shows the project index's FLEx headword (affix markers, homograph number; `headwordsOf`, sent to the panel as `PanelState.headwords`), with PanGloss's bare `Morph.headword` as the fallback. The hover draws the Word row once above the analyses; the panel draws it in every tab.

Method: I ran pangloss v0.39.17 linux-x64 under `systemd-run --user --scope -p MemoryMax=4G nice -n 10`, on COPIES, in /tmp/claude-1000/vern-analysis/ (drive.py, view.py, cards.mjs, outN.jsonl).
- Small project: Motif-J5-Indonesian.fwdata (C:\ProgramData\SIL\FieldWorks\Projects; 6.7 MB; 76 entries; vernacular `id`, analysis `en`) plus its WritingSystemStore.
- Real grammar: swh.fwdata copied from /home/johnm/work/_scratch780/g (11.9 MB; 5,785 entries; 5,870 senses; vernacular `swh`; no WritingSystemStore beside it).
- The Indonesian project parses few multi-morph words, so swh carries most numbers.
- I once wrote a scratch file to /home/johnm/work/scripts by mistake. I moved it to the scratch dir and removed the directory.

## Findings

### F1. Gloss question, settled: `serve` + `traceDetails:true` gives word -> morphs with form, gloss, category and entry/MSA/form ids

Routes tested:

| Route | Gives | Does not give | Cost (swh) |
|---|---|---|---|
| serve `parse` (default) | string `"nitakwenda\t+++\|ni+?ta+?kwend+?a\n"` | no ids, no glosses | 1-5 ms per word |
| serve `parse` + `traceDetails:true` | per analysis, per morph: form, headword, gloss, category name and abbrev, MSA kind, slot, entryId/formId/msaId | no per-morph surface substring, no definition, feature values are GUIDs | 120-250 ms wall per word; 1.2-3.3 MB JSON (parseMs 3-24, renderMs 60-130) |
| `batch --analyses a.jsonl --morph-spans --query-fields` | per reading: ordered `{form, msa, entry, signature}` GUIDs, plus per-morph surface spans (`ni`,`ta`,`kwend`,`a` with byte offsets) | no gloss or name text; not a serve op | 0.3 s for 3 words including load |
| `parse <fwdata> <word> --gloss` | one line `gloss:\thand-his` | per-morph data; `--gloss --json` is refused ("--json needs --trace") | about 80 ms per process |
| `parse ... --natural-gloss=eng` | `eng:\tbook (his)` | per-morph data | about 80 ms per process |

- `--gloss` and `--natural-gloss` are one-line human renderings, so they do not answer the question. `traceDetails` does.
- `--describe` lists the serve parse request fields as only `id, op, word, traceDetails, ruleTrace, ruleCosts`. Nothing drops the trace tree, and there is no `gloss`, `analyses` or `morphSpans` option. This is the main upstream gap (P1).

Exact shape (swh/Indonesian, trimmed):
```jsonc
{"id":"g3","type":"result","status":"ok","exitCode":0,"guessed":false,"workSteps":6849,
 "timing":{"parseMs":2,"renderMs":98},
 "result":{ // keys: categories,hostCapture,provenance,result,schema:"pangloss.trace-details",schemaVersion:7,search,trace,word
  "provenance":{"grammar":{"name":"..","sourceKind":"fwdata","grammarHash":".."},"parser":{"name":"pangloss","version":"0.39.17"},
                "writingSystems":{"analysis":["en"],"vernacular":["id"]}},
  "search":{"capped":false,"completed":true,"invalidShape":false,"timedOut":false,"elapsedNs":2080188,"workSteps":2707},
  "result":{"signature":"+|mem+?baca","guessed":false,"analyses":[{
    "analysisId":"analysis-0","index":0,"surface":"mem+?baca",
    "projection":{"profile":"pangloss.parse-analysis","status":"available","error":null},
    "morphs":[
     {"form":{"text":"meⁿ","writingSystem":"id","sourceId":"<MoForm>"},
      "headword":{"text":"meN","writingSystem":"id","sourceId":".."},
      "gloss":{"text":"AV","writingSystem":"en","sourceId":"<LexSense>"},
      "identity":{"entryId":"c0ea3a41-..","formId":"fbdc75b4-..","msaId":"ed253a2a-..","inflTypeId":null,"quality":"authored"},
      "msa":{"kind":"inflectional","id":"..","category":{"abbreviation":"v","name":"Verb","id":".."},"slot":null,"slots":[]},
      "inflectionClass":null,"guessedString":null,"features":{"status":"unavailable"}},
     {"form":{"text":"baca",..},"gloss":{"text":"read",..},"identity":{..},"msa":{"kind":"stem","category":{..}}}]}]}}}
```
- swh affixes also carry `slot:{id,name:"S-NC",optional:false}` and `features:{status:"captured",source:{values:[{feature:guid,value:{kind:"closed",value:guid}}]}}`. Feature names are not resolved.
- swh results:
  - `nitakwenda` = ni (SM.1SG) + ta (FUT) + kwend (walk) + a (IND), all `v`.
  - `watu` = wa (NC.2) + tu (person), both `n`.
  - `akarudi` lists a null affix `∅` (IND).
  - `ikatokea` has 2 analyses (tok+e APPL, or toke).
  - `nawe` has 1 morph, `prep`.
- The surface piece of each morph (`mem`) exists only in the combined `surface` string, which uses a `+?` joiner. The meaning of `?` is unverified, so do not parse it. Use batch `morphSpans` or host-side offsets.
- `form.text` is the underlying allomorph (`meⁿ`, `kwend`). `headword.text` is the entry (`meN`).

States:
- `status:ok` with `analyses:[]` and signature `-` means unparsed (`waefrathi`).
- `status:SKIPPED` with `search.invalidShape:true` means the word has characters outside the phoneme inventory (`xqzvk`, `zzzqq`).
- `status:CAP` (`--work-cap 3000` on `ikatokea`: `search.capped:true, completed:false`, exitCode still 0). `TIMEOUT` and `MEMCAP` also exist.
- `guessed` is a top-level flag, plus `morphs[].guessedString` and `identity.quality`. I could not make the guesser fire: swh with `--guess` still returned no analysis for `waefrathi`. Guessed display is **unverified**.

Latency (WSL2, nice 10):

| | Indonesian | swh (5,785 entries) |
|---|---|---|
| ready (process start to ready line) | 0.15 s (loadMs 81-257) | 0.92 s (loadMs 850: import 639, compile 76) |
| plain parse | 1-5 ms | 1-5 ms |
| traceDetails parse | 5-10 ms, 88 KB | 120-250 ms, 1.2-3.3 MB |

- The docs claim 7-9 s load for 22,237 entries (`serve-protocol.md:3`). I had no such project and did not test it.
- A 500-unique-word document takes about 1 s with plain parse and about 100 s with serial traceDetails on swh. traceDetails is therefore for the cursor or selection word only. Whole-document analysis needs a lighter route (P1).
- `import` of swh takes 0.58 s.
- Serve bug found: `serve < requests.jsonl` (EOF right after the requests) prints only `ready` and exits 0, and the queued requests get no reply. The same input followed by `sleep 1` before EOF answered all 13. A host must keep stdin open until it has every reply.

### F2. Entry data for the hover
PanGloss alone gives only chips:
- Trace-details per morph: headword, gloss of the chosen sense in one analysis WS, category, MSA kind, slot, ids.
- It gives no citation form, no morph type, no definition, no other senses and no other allomorphs.
- serve `inventory` is phonology only (natural classes and features; `serve-protocol.md:139-158`). There is no lexicon op.

The snapshot (`pangloss import X.fwdata --out snap.json`, schema `pangloss.snapshot` v3) holds lexicon data:
- Per entry: `guid`, `lexemeMorphType` (a name), `allomorphs[{guid,morphType,isAbstract,forms[{ws,form}]}]` (optional `process`, `environments`, `stemName`, `inflectionClasses`), `msas[]` (`kind`, `guid`, `part_of_speech` GUID, slots, features), `senses[{guid,gloss[{ws,form}],msa}]`, optional `citationForm`, `definition`, `entryRefs`.
- `morphology.partsOfSpeech[{guid,name,abbreviation}]`.
- Key-union check: Indonesian has `citationForm` on 3 of 76 entries and `definition` on 7 of 79 senses. swh has neither.
- Snapshot weaknesses:
  - The file is 15 MB (Indonesian) and 53 MB (swh), roughly 70-80% `conversionProvenance`.
  - It has no homograph number, no morph-type Prefix/Postfix markers (needed for `-a`, `meⁿ-`), no semantic domains, examples or comments.
  - Loading it per project is a poor trade.

Reading the fwdata directly in TypeScript is easy. I prototyped it in Node with regexes and no XML library (`/tmp/claude-1000/vern-analysis/cards.mjs`):
- swh (11.9 MB): read 50 ms, scan 55 ms (34,406 objects, 23k kept), 2 cards built in 7.6 ms.
- Indonesian: scan 22 ms.
- With a real streaming parser (sax, saxes or fast-xml-parser) I expect 3-10x that, a few hundred ms. This is an estimate, not measured.
- Index once per project in the extension host, invalidate on file mtime.

Format, verified on the Indonesian file:
- `<rt class="LexEntry" guid ownerguid>` objects are flat. Refs are `<objsur guid t="o|r"/>`.
- Multi-unicode (`CitationForm`, `Gloss`, `Form`, `Name`, `Abbreviation`) is `<AUni ws="..">text</AUni>`.
- Multi-string (`Definition`, `Description`) is `<AStr ws><Run ws>text</Run></AStr>`.
- Entry card sources:
  - `LexEntry`: `CitationForm?`, `LexemeForm` (ref to `MoStemAllomorph`, `MoAffixAllomorph` or `MoAffixProcess`; its `Form`, and its `MorphType` ref to `MoMorphType`, which has `Name`, `Abbreviation`, `Prefix`, `Postfix`), `AlternateForms`, `HomographNumber`, `Senses`.
  - `LexSense`: `Gloss`, `Definition`, `MorphoSyntaxAnalysis` ref, `Source`.
  - MSA (`MoStemMsa`, `MoInflAffMsa`, `MoDerivAffMsa`): `PartOfSpeech` ref (`Name`, `Abbreviation`). Derivational MSAs have From/To POS.
- FLEx headword rule: citation form, else lexeme form, wrapped in the morph type's markers, plus homograph number. Evidence: `Src/FdoUi/LexEntryUi.cs:679` and `FwParatextLexiconPlugin/FdoLexEntryLexeme.cs`. The LCM source (`LexEntry.HeadWord`) is not in the FieldWorks checkout (it is a NuGet), so I could not read it.
- Card quality from the prototype:
  - swh `ni`: prefix, SM.1SG, POS `Verb`/`v`.
  - swh `end`: allomorphs `end` and `kwend`, gloss `walk`.
  - Indonesian `-i`: three senses (APPL / LOC / CAUSi), with definitions.
  - Indonesian `ke- -an`: citation form set, circumfix.
- Quality depends on the project. Every swh sense has only `Gloss` and `MorphoSyntaxAnalysis` (no definitions or examples). The card must hide empty rows and degrade to gloss, category, morph type and allomorphs.
- Edge cases:
  - `MoAffixProcess` (Indonesian circumfixes) has `Input`/`Output` where other allomorphs have a plain form.
  - `MorphType` names exist in several languages (en/es/fr).
  - Variants (`EntryRefs`) exist (1 in swh).
  - I did not check subsenses or the other run attributes (bold, style).

### F3. Writing systems
- WS ids: the `LangProject` object in the fwdata has `CurVernWss` and `CurAnalysisWss` (first = default) and `VernWss` and `AnalysisWss` (all). Indonesian: `id` and `en`. PanGloss also reports them in `provenance.writingSystems` (trace-details) and `project.vernacularWritingSystems` (snapshot).
- Definitions: `<project>/WritingSystemStore/<tag>.ldml` (12 files here). PanGloss reads only exemplar characters from them (`pg-fwdata/src/lib.rs:121,152,202`). It exports no font or direction.
- RTL: `<layout><orientation><characterOrder>left-to-right|right-to-left`. All 11 sample files that have it say `left-to-right`. I had no RTL sample, so the `right-to-left` spelling comes from the LDML spec and is unverified here.
- Font: `<special xmlns:sil><sil:external-resources><sil:font name="Andika" types="default"/>...`.
  - The first font whose `types` contains `default` wins. FieldWorks uses `ws.DefaultFontName` (`Src/Common/Controls/Widgets/DataGridView/FwTextBoxColumn.cs:375`).
  - Some `sil:font` elements have no `types` or have children (`Charis`, `Noto Sans`).
  - Many are SIL fonts (Andika, Charis, Doulos) that the user may not have installed.
- A missing store (swh scratch copy) is tolerated silently by PanGloss. Fall back to `C:\ProgramData\SIL\WritingSystemRepository\<tag>.ldml` (exists), then to ltr with the system font.
- Render each string as `<span lang="id" dir=".." style="font-family:..">`. Isolate morpheme markers (`-a`, `meⁿ-`) with `<bdi>` in RTL WS.

### F4. Motif shapes
Motif's `ParserReadingMorph(Form, Gloss, Category, InflectionType, Guessed, FieldWorksLink)` is at `src/SIL.Motif.Contract/Responses/ParseAnalysis.cs:~104`, from the earlier orientation note and not re-read. Vern's `Morph` is a superset: it adds ids, slot and surface.

## Proposed design

Triggers, cheapest first:
1. **Cursor word** (always on): debounce 150 ms, one `traceDetails` parse (120-250 ms on swh), cache by word.
2. **Selection**: unique words, serial `traceDetails` with a progress bar, limit 50. Above 50, fall back to plain parse and show status dots.
3. **Whole document**: plain `parse` only (1-5 ms per word). Colour words parsed, ambiguous (several analyses), unparsed or SKIPPED. Spell check and the analysis view share this. Details load on demand through trigger 1.
4. **Editor hover** on a word: same as trigger 1, with "open in panel".

Views:
- **Analysis panel** (React webview): a header with the word in the vernacular font and a status chip (`parsed (2)`, `not recognized`, `guessed`, `has a letter this language does not use` for SKIPPED, `too many possible readings; stopped`; the technical status is in the chip tooltip). Below it, one interlinear block per analysis as tabs: lines form (vernacular) / gloss (analysis) / category, one column per morph, `∅` shown, slot in a tooltip, guessed morphs dashed.
- **Entry card** (hover, pinnable): headword with markers, morph type chip, senses (gloss, definition, POS, with the parse-chosen sense highlighted), allomorphs (matched one bold), copy `silfw:` link. No write actions. Empty rows hidden.

Data flow:
- The extension host holds `EngineClient` (v0 is a `pangloss serve` child; WASM later) and `ProjectIndex` (fwdata reader indexed by guid, plus the WS table from LDML). The webview receives plain JSON.
- `ProjectIndex` is engine-independent, so it survives the WASM swap.

```ts
type WsId = string;
interface WsInfo { id: WsId; kind: "vern" | "analysis"; rtl: boolean; fontFamily?: string; isDefault: boolean }
interface MultiStr { [ws: WsId]: string }
type ParseStatus = "ok" | "no-parse" | "invalid-shape" | "cap" | "timeout" | "memcap"; // serve: ok|CAP|TIMEOUT|MEMCAP|SKIPPED
interface Morph {
  form: string; formWs: WsId;              // underlying allomorph "meⁿ"
  surface?: string;                        // from morph spans, when available
  headword: string;                        // "meN"
  gloss: string; glossWs: WsId;
  category?: { abbr: string; name: string; id: string };
  kind: "stem" | "inflectional" | "derivational" | "other";
  slot?: { id: string; name: string; optional: boolean };
  guessed: boolean;
  entryId: string; formId: string; msaId: string; inflTypeId?: string; senseId?: string;
}
interface Analysis { id: string; index: number; surface: string; morphs: Morph[]; guessed: boolean }
interface WordAnalysis { word: string; status: ParseStatus; analyses: Analysis[]; capped: boolean; guessed: boolean; workSteps: number; elapsedMs: number }
interface Sense { id: string; gloss: MultiStr; definition?: MultiStr; posAbbr?: MultiStr; posName?: MultiStr; msaId?: string }
interface Allomorph { id: string; form: MultiStr; morphType: string; markers?: { prefix?: string; postfix?: string } }
interface Entry { id: string; headword: MultiStr; citationForm?: MultiStr; lexemeForm: MultiStr; morphType: MultiStr;
                  homograph?: number; allomorphs: Allomorph[]; senses: Sense[] }
interface EngineClient { analyze(word: string, opts?: { detail?: "light" | "full" }): Promise<WordAnalysis>; dispose(): void }
interface ProjectIndex { entry(id: string): Entry | undefined; ws(): WsInfo[] }
```
Against Motif's `ParserReadingMorph`, this adds ids, `surface`, `slot`, `kind` and `status`, and drops marker-decorated form strings in favour of WS-tagged text.

## Open questions for the owner (ranked)
1. Detail for the cursor and selection only, or the full-document interlinear on open? I'd choose cursor and selection only, with plain parse for the document, because traceDetails costs 120-250 ms and 1-3 MB per word (about 100 s for 500 words on swh). Whole-document becomes cheap if P1 lands.
2. Read entry fields from the fwdata in TypeScript, or wait for PanGloss to serve them? I'd choose TypeScript now, because PanGloss gives no definition, citation form or allomorph list, and a regex prototype loads 12 MB in about 100 ms. The cost is a second fwdata reader to maintain.
3. Show every analysis or only the first? I'd choose all, as tabs in PanGloss order, because `ikatokea` already has 2 and a grammar writer wants to see ambiguity.
4. Show guessed analyses? I'd choose off by default with a setting, because I could not exercise the guesser and it would blur known versus unknown.
5. Fonts: use the project font when installed and fall back, or bundle SIL fonts? I'd choose the project font then a Noto/Charis fallback stack with no bundling in v0, because bundling needs a license review.
6. When FLEx re-saves the fwdata, reload automatically or on request? I'd choose watching mtime and showing a "reload" banner, because reload takes 1-9 s and a silent restart mid-hover is surprising.
7. Add a Leipzig or natural-gloss line? I'd choose per-morph columns only, joining the morph glosses with `-` in the host, because `--gloss` is one process per word and not in serve.
8. Show all analysis WS or the first? I'd choose the first, with a dropdown, because swh senses have `en` only.

## Proposed issues
1. **PanGloss: serve `parse` `analyses` mode** (`analyses:true`, `morphSpans:true`) returns the parse-analysis row plus per-morph form, headword, gloss and category text, with no trace tree. It cuts about 1-3 MB and 120-250 ms down to about 1 KB and a few ms, and it unblocks whole-document analysis.
2. **PanGloss: serve lexicon read op** (entry by guid: citation, lexeme, morph type, allomorphs, senses with gloss, definition and POS names). Optional, because the TypeScript reader works for v0.
3. **PanGloss: expose WS info** (direction, default font, WS list) in `ready` or a `project` op. Today only exemplar characters are read from LDML.
4. **PanGloss: serve drops queued requests when stdin hits EOF.** `serve < reqs.jsonl` prints only `ready` and exits 0. Drain pending requests before exit, or document the rule.
5. **PanGloss: trace-details `morphs[].surface` and resolved feature names.** `surface` is a `+?`-joined string and feature values are GUIDs.
6. **vern: `EngineClient.analyze` and `ProjectIndex`** with tests against the Indonesian and swh copies, and a TypeScript fwdata reader spike.
