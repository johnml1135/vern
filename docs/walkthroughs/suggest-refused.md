# When Vern's spelling suggestions stop with a warning

For the Linguist, Writer or Translator who presses `Ctrl+.` on a marked word and sees no "Change to" lines, plus a warning at the bottom right. By the end you know what the warning means and what to do. There is no picture: the pinned PanGloss never refuses a request Vern builds correctly, so the warning cannot be shown with the sample grammar (see "Why there is no picture").

## What you see

Ask for the quick fixes of a marked word (`Ctrl+.`). If PanGloss refuses the request itself, Vern shows one warning, once for each distinct message, and writes the same line to the **Vern** output channel:

> Vern spell: PanGloss refused the suggest request: *PanGloss's own words*

For example `... refused the suggest request: "costTable": missing field `schemaVersion``. The lightbulb then lists no "Change to" words, as it does when PanGloss has no close word, but now you are told why.

## What to do

- Nothing changes in your files and your text is safe. Spell checking (the underlines) keeps working; only suggestions are affected.
- Copy the message and file an issue on johnml1135/vern with it, with your Vern and PanGloss versions (`Vern: Show Output`). It means Vern sent something PanGloss does not accept, which is a Vern bug.
- To stop the suggestions being weighed by typing slips while it is fixed, leave `vern.spell.keyboard` unset for the language: with no keyboard named Vern sends no cost table at all.

## Why there is no picture

The warning needs a PanGloss that refuses `suggest`. The pinned binary accepts every request Vern builds (the live test sends the generated cost table to PanGloss v0.39.32 and gets no `bad_request`), so the integration suite cannot provoke it without a fake server, and a picture of a staged message would show nothing real. The behaviour is covered by the unit test "surfaces a bad_request from suggest once" in `packages/vscode/src/spell-controller.test.ts`.

## Persona review

- **Linguist** (tam, 56,000-line lists): sees the warning at most once per distinct message per session; a grammar with no close word still shows nothing, so the warning does not appear for normal "no suggestion" cases. Works. Gap: the text quotes PanGloss's field names, which a Linguist cannot act on beyond reporting it.
- **Writer** (a Tamil text of a few hundred lines): the same single warning; no wording beyond "PanGloss refused the suggest request". Works.
- **Translator**, **Academic**: not touched; suggestions behave as before.
