# Read and edit a file in Interlinear Mode

Interlinear Mode shows word-by-word glosses, morpheme breaks, or both right beneath your text while keeping the real file editable underneath. Normal files still open as plain text until you turn Interlinear Mode on.

## Before you start

- A FieldWorks project is open (`Vern: Pick FieldWorks Project`). Without a project, your text is still shown and editable with a notice explaining how to load glosses.
- Open any supported file: `.usfm`, `.sfm`, `.usx`, `.txt`, `.md`, `.markdown`, `.fw.md`, or `.fwmd`.

## 1. Turn Interlinear Mode on and off

Click the **Vern: Toggle Interlinear Mode** icon in the editor title bar, or run `Vern: Toggle Interlinear Mode` from the Command Palette.

**What you should see**

- Vern opens the same file in **Vern Interlinear** with line numbers on the left and a compact toolbar across the top.
- A status-bar item appears on the right: `Interlinear: Glosses` (or `Morphemes` / `Both`).
- Click **Interlinear: ON** in the toolbar (or run `Vern: Toggle Interlinear Mode` again) to return to the plain-text editor.

## 2. Switch between Glosses, Morphemes, and Both

Use the segmented buttons (**Glosses** | **Morphemes** | **Both**) in the top bar, click the status-bar item, or run `Vern: Interlinear Display Mode` (`vern.interlinear.mode`).

**What you should see**

- **Glosses**: one gloss row below each word. Grammatical tags (such as `SM.3SG.1`, `PST`, `IND`) use a cool tint; lexical stems use a warm tint.
- **Morphemes**: one morpheme-break row below each word (such as `a-li-kuw-a`).
- **Both**: morpheme breaks stacked above glosses.
- Wider glosses automatically push the next word over so columns never overlap.
- USFM markers (`\id`, `\c`, `\p`, `\v`, `\f ... \f*`) stay highlighted and unglossed.

## 3. Cycle through ambiguous readings

When a word has more than one reading, a small count badge (for example, `2` or `3`) appears next to its gloss.

**What you should see**

- Click the badge to cycle locally through the other readings for that word.
- Words with no analysis show a muted underlined `?`.
- If the engine reports an error for a word, it shows `!` with the error message on hover instead of `?`. Errors are not cached, so refreshing or scrolling back retries them.

## 4. Edit text inline

Click any word to edit it in place; click any raw segment (such as a USFM marker), click a line number, or press `F2` on a word to edit the raw line.

**What you should see**

- Press `Enter`, blur the input, or type a space inside a word to commit the change directly to the backing document (so undo/redo and save work as usual).
- Press `Escape` to cancel without changing the file.
- External edits (undo, redo, or edits in another tab) keep the interlinear view synchronized automatically.

**If it does not work**

- If the top bar says **Open a FieldWorks project to see glosses**, run `Vern: Pick FieldWorks Project`.
- If the file's language settings cannot be read, the error appears in the top bar and in the Vern output channel.

## Who this is for

### Linguist
Quickly check morpheme breaks, Leipzig glosses, and ambiguous parses inline across a scripture book or field text without copying words into a separate table.

### Translator
Read a draft chapter with glosses tucked underneath while keeping USFM markers clean and editing words directly.

### Writer
Toggle Interlinear Mode on when checking how a sentence splits into parts, then toggle right back to plain text.
