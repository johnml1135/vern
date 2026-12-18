# When Vern's spelling suggestions stop with a warning

For the Linguist, Writer or Translator who presses `Ctrl+.` on a marked word and sees no "Change to" lines, plus a warning at the bottom right. By the end you know what the warning means and what to do. The picture uses the public Tamil sample grammar and a stand-in PanGloss that refuses every `suggest`.

## What you see

Ask for the quick fixes of a marked word (`Ctrl+.`). If PanGloss refuses the request itself, Vern shows one warning, once for each distinct message, and writes the same line to the **Vern** output channel:

> Vern spell: PanGloss refused the suggest request: *PanGloss's own words*

For example `... refused the suggest request: "costTable": missing field `schemaVersion``. ![The Quick Fix menu has no "Change to" lines, and the warning is at the bottom right](img/suggest-refused.png)

**What you should see:** the warning (a yellow triangle, `Vern spell: PanGloss refused the suggest request: ...`, cut short by the narrow toast; hover it to read it all), and a menu with This word is fine and the three entries marked "(for linguists)" (add with details, edit the words added to the grammar, show the grammar's reading). The lightbulb then lists no "Change to" words, as it does when PanGloss has no close word, but now you are told why.

## What to do

- Nothing changes in your files and your text is safe. Spell checking (the underlines) keeps working; only suggestions are affected.
- Copy the message and file an issue on johnml1135/vern with it, with your Vern and PanGloss versions (`Vern: Show Output`). It means Vern sent something PanGloss does not accept, which is a Vern bug.
- To stop the suggestions being weighed by typing slips while it is fixed, unset `vern.spell.keyboard` for the language. A language PanGloss maps to a keyboard still gets that keyboard's table, so choose a layout in the setting only where you want one; a language with none mapped sends no cost table at all.

## How the picture is made

`packages/vscode/test/integration/integration.test.ts` (test "suggest refused") sets `vern.pangloss.path` to `packages/vscode/test/fixtures/refusing-suggest-pangloss.mjs`, which runs the real pinned PanGloss and answers only `suggest` with `bad_request`. The warning cannot come from the pinned binary itself, which accepts every request Vern builds. Run it alone, headless: `VERN_INTEGRATION_GREP="suggest refused"` with `npm run test:integration` under a virtual display (never `DISPLAY=:0`). Light theme only: the warning does not depend on colour. The unit test "surfaces a bad_request from suggest once" in `packages/vscode/src/spell-controller.test.ts` covers the once-only rule.

## Persona review

- **Linguist** (tam, 56,000-line lists): sees the warning at most once per distinct message per session; a grammar with no close word still shows nothing, so the warning does not appear for normal "no suggestion" cases. Works. Gap: the text quotes PanGloss's field names, which a Linguist cannot act on beyond reporting it.
- **Writer** (a Tamil text of a few hundred lines): the same single warning; no wording beyond "PanGloss refused the suggest request". Works.
- **Translator**, **Academic**: not touched; suggestions behave as before.

A word of over 64 characters gets the same warning (its message names the length, so words of different lengths may each warn once): PanGloss refuses it (`bad_request`, its message names the length) and Vern no longer checks the length itself ([#448](https://github.com/johnml1135/vern/issues/448)). The underlines and the checks of every other word go on.
