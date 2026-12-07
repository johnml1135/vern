# @vern/fieldworks

Reads a FieldWorks project (`.fwdata` plus `WritingSystemStore`) for vern. Node only: no `vscode`, no React. Read only: it never writes to a project.

```ts
const handle = await openProject(fwdataPath, { cacheDir });        // copy to cache (L17)
const ix = await ProjectIndex.build(handle.cachedPath, { repositoryDir });
ix.entry(guid);   // Entry: headword, allomorphs, senses with POS
ix.ws();          // WsInfo[]: rtl, default font, exemplar and punctuation sets
ix.wordforms();   // WfiWordform forms with SpellingStatus
ix.texts();       // Text titles and paragraphs as runs with ws
await handle.isStale(); await handle.refresh();   // source mtime changed
```

## Parser choice: saxes

`saxes` streams: `parser.write(chunk)` takes the file in 1 MB pieces, so a 167 MB project (ceb) never sits in memory as a string or a tree. It is strict (well-formedness errors surface), has no dependencies, and is the maintained successor of `sax`. `fast-xml-parser` is built around parsing a whole document into an object tree, which is the wrong shape for 100 MB+ files where we keep 15 of the 100+ classes; saxes events let us drop the rest as they pass. No regexes parse the XML.

## What is indexed

Classes kept: `LangProject`, `LexEntry`, `MoStemAllomorph`, `MoAffixAllomorph`, `MoAffixProcess`, `MoMorphType`, `LexSense`, `MoStemMsa`, `MoInflAffMsa`, `MoDerivAffMsa`, `PartOfSpeech`, `WfiWordform`, `Text`, `StText`, `StTxtPara`. Every other `<rt>` is skipped without building anything.

- Multi-unicode (`<AUni ws>`) and multi-string (`<AStr ws><Run ws>`) become `MultiStr` maps; multi-string runs of one ws are joined.
- `MoAffixProcess` allomorphs keep their `Form` and the ids of `Input` and `Output`.
- `EntryRefs` are ids only. Subsenses are not read yet. Paragraphs are strings (runs with ws), no segments.
- Headword (analysis.md F2): citation form, else lexeme form, per ws; wrapped in the lexeme form's morph-type `Prefix`/`Postfix` unless the stored form already carries it (circumfix citation forms such as `ke- -an`); the homograph number is appended when above zero (plain digits; FLEx subscripts it).
- A derivational sense shows the *To* part of speech.
- `SpellingStatus` 0/1/2 maps to undecided/correct/incorrect (read from FieldWorks code use, not verified against a project that uses them).
- `ws()`: LDML from `<project>/WritingSystemStore/<tag>.ldml`, then the injected `repositoryDir` (`<ProgramData>/SIL/WritingSystemRepository`), else ltr with no font. `rtl` is `characterOrder`, the font is the first `sil:font` whose `types` contains `default`, exemplar sets are expanded from the UnicodeSet-lite strings (ranges, `\uXXXX`, `{multi}`); full UnicodeSet syntax is not supported.

## Cache

`openProject` copies the file and its store to `<cacheDir>/<sha(path)>-<mtimeMs>/`, writes through a tmp dir and a rename, and drops older copies of the same project on refresh. The source is only read.

## Tests

`npm run test:unit` runs the fixtures under `test/fixtures` (hand-written XML shaped like a FieldWorks 9 `.fwdata`). Set `VERN_TEST_FWDATA` to a COPY of a project to run `test/live.test.ts`; `VERN_TEST_WS_REPO` optionally points at a WritingSystemRepository.
