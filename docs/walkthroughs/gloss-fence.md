# Write an example as a gloss fence

For a Writer or a Linguist who keeps examples in a Grammar Guide (`*.fw.md`). At the end an example is a block of lines that line up word by word, has a number, and can be pointed to from the text. The pictures use a generated Guide of real size (60 sections, 180 glosses, over 900 lines) on public Tamil words from the sample grammar, not a real project.

## Before you start

- A Guide open as a file (a working copy, `*.fw.md`) whose front matter names `vernacular:` and `analysis:`.
- Old examples written as `::: {.interlinear}` are not read any more. Vern warns on them ("`{.interlinear}` is not read any more") and leaves them as an ordinary block. To convert one, write each line as a tier: `word:` becomes `\tx-<tag>`, `morphemes:` `\mb-<tag>`, `gloss:` `\ge-<tag>`, `translation:` `\ft-<tag>`, and drop the `[...]{.v}` marks.

## 1. Write the example

Type three backticks and `{.gloss #my-id}`, then one tier per line, then three backticks. The tag after the dash is the language (`ta`, `en`); leave it off and the line is in the Guide's vernacular (`\tx`, `\mb`) or analysis language (the others).

```
```{.gloss #ex-went}
\tx-ta  சென்றான் சென்றான்
\mb-ta  செல்-ற்-ஆன் செல்-ற்-ஆன்
\ge-en  go-PST-3SG go-PST-3SG
\ft-en  'he went, he went'
```
```

Split words with spaces and morphemes with `-` or `=`. Every word needs the same number of morphemes in the word line, the morpheme line and the gloss line.

![A gloss in the live editor, drawn as a card of aligned columns with its free translation under it](img/gloss-fence-live-editor.light.png)

**What you should see**

- The live editor draws the gloss as a card of aligned columns, with your free translation under it. Put the cursor in it and the lines you typed show, with the `\tx`, `\mb` and `\ge` markers dimmed.
- In the Guide view the example has a number, `(1)`, and the words sit in columns.

![The Guide view: the first example numbered (1), its words in columns, its free translation, and the engine check under it](img/gloss-fence-guide-view.light.png)

**If it does not work**

- A gloss whose words do not line up is shown as you wrote it, in a plain block with no number, and Problems says where ("Word 1: `\ge` has 2 morphemes, `\mb` has 3.").
- A tier Vern does not know (`\xx`), a `\tx` that appears twice, or no `\tx` at all is also an error on that line.
- A gloss inside a list item is read for its problems, but Vern says the list item holds unsupported markup. Put it outside the list.

## 2. Group examples and point to them

Put several glosses in a `::: {.example #grp}` block and they share one number with letters, `(2a)`, `(2b)`. Write `[(2b)](#ex-went)` in the text to point to one: the Guide view shows the current number, so the link follows the example if you add one above it.

**If it does not work**

- A pointer to an id that does not exist is an error on that line (`fwmd.ref.unknown`).
- The live editor's cards are not numbered: the number depends on the whole Guide, which the editor does not show. The Guide view is where you read the numbers.

Spell check and Search read the `\tx` tier's words in the tier's language, as they read the word line of the old interlinear block.

## 3. Check the words against the grammar

Run checks (see [Work in a Guide](working-in-a-guide.md)) parses each word of the `\tx` line with the project's engine and tells you when a word does not parse, when a morpheme is not in the lexicon, or when the engine's analysis differs from yours. The problem sits on the word it is about.

## In the dark theme

![The same gloss in the dark theme](img/gloss-fence-live-editor.dark.png)

![The Guide view in the dark theme](img/gloss-fence-guide-view.dark.png)

## Who this is for

### Linguist

At the keyboard with a Guide of 1,600 lines and a few hundred examples. The steps work: the integration test reads a converted copy of the sample Guide plus 60 sections of glosses and groups, checks that it reads with no error and writes back byte for byte. Gaps: the live editor does not number examples (#330); a gloss cannot sit in a list item (#331).

### Academic

Cites examples in a paper by number. The numbers and `[(2b)](#id)` pointers work in the Guide view. Gap: nothing exports the numbers to another format yet (#333).
