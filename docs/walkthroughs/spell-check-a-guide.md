# Spell check a Guide that mixes languages

You keep notes in a Grammar Guide (a `.fw.md` file): English around the edges, Tamil words you want checked, and a stretch in Arabic. You want Vern to underline the mistyped Tamil words and leave the rest alone. By the end you have marked which words are Tamil, seen only those checked, and read what Vern says about the text it skipped.

The pictures use the public Tamil sample grammar (`tam-v0.1.0`) and the passage's own words plus one misspelling. No private data is in them.

## Before you start

- Open a Tamil project (`Vern: Download Sample Grammar…`, then `Vern: Pick FieldWorks Project`).
- Open the Guide. Its front matter says which language is which:

```
---
fwmd: 1
vernacular: ta
analysis: en
---
```

## 1. Say which words are Tamil

Put a Tamil word or phrase in a span: `[அவன் சென்றான்]{lang=ta}`. A shorter way for the Guide's own languages: `[தட்டச]{.v}` is the `vernacular:` language (Tamil here) and `[word]{.a}` is the `analysis:` one. A stretch of lines in another language goes in a block:

```
::: {lang=ar dir=rtl}

مرحبا بالعالم

:::
```

Text with no mark has no language. Vern does not guess that it is English or Tamil, so it does not check it.

![The Guide with only the Tamil typo underlined, the English, the Arabic block and the unmarked words quiet](img/spell-fwmd-lang.light.png)

![The same in the dark theme](img/spell-fwmd-lang.dark.png)

**What you should see**

- A squiggle under `தட்டச` and nowhere else; the Tamil span `அவன் சென்றான்` is checked and quiet. The unmarked words (`qzxv`), the English span and the Arabic block are quiet (the Arabic lines sit just below the cropped picture).
- The status bar says **Spell: on (some text skipped: no grammar for Arabic)**. It names the Arabic because there is no Arabic grammar; when the only text left out is unmarked text it says "no language" instead.

**If it does not work**

- A `{.v}` or `{.a}` span is underlined as a problem and not checked: the front matter has no `vernacular:` or `analysis:` line to say which language it is. Add the line.
- `{ws=ta}` does nothing any more: write `{lang=ta}`.
- You want the unmarked words checked too: put them in a folder the language map names (`languageMap` in `pangloss.config`) or list the language in the config's `languages`; unmarked Guide text uses those, and never the project's default on its own.

## Who this is for

Run on the real sample: the integration suite writes this Guide into its workspace, waits for the check, and asserts that the typo is the only word marked. A thousand-line Guide with Tamil spans, an Arabic block and unmarked English is checked and searched the same way on the pinned PanGloss (the live test `fwmd-lang.test.ts`).

### Writer

Writes a draft with a few Tamil quotes in English prose. She marks the quotes once and then trusts the squiggles; the cost is the marking. A quiet page now means the marked words are right, and the status bar says text was skipped, so quiet is not mistaken for checked. Gap: when Arabic and unmarked text are both skipped, the status names only the language; the unmarked part is not mentioned (to file).

### Translator

Has a Guide per book section with Tamil examples between English commentary. Per-file steps work; checking every Guide in a folder at once is the Words view and the Word Report.

### Linguist

Marks examples with `{.v}` and glosses with `{.a}`, as the format asks. Missing front-matter languages are reported on the span, which is what she needs to fix an export. Search finds words only in the vernacular spans, so a gloss never shows up as a hit.

### Academic

Not touched: no counts are produced here. The skipped-text note says that part of the file was not read and why.
