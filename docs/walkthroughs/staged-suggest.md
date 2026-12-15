# A slow word: "Still looking..." in the quick-fix menu

For the Writer and the Linguist. A long or oddly spelled word can take PanGloss a few seconds to find corrections for. Vern shows what PanGloss has after the first moment, says it is still looking, and gives you the rest when it arrives. PanGloss decides what to show and in what order; Vern only shows it.

Needs a PanGloss that sends a first answer ([PanGloss #1326](https://github.com/sillsdev/PanGloss/issues/1326)). With an older one nothing here changes.

## Steps

1. Put the cursor on a word with a squiggle and press Ctrl+. (the lightbulb). The menu opens at once, or after about a second for a hard word.
2. **What you should see:** the corrections PanGloss has found so far, and under them **Still looking... (choose this to see the full list)**, then the usual "This word is fine" entry.
3. For a word PanGloss finished at once, there is no such entry: the menu is the whole list.
4. Choose **Still looking...** (or close the menu and open it again in a few seconds). Vern waits for PanGloss to finish and opens the menu again. **What you should see:** the full list, no "Still looking" entry.
5. Type in the document while it is looking: the search for the old word is cancelled, and the menu you open next is for the new text.

## Why the menu does not update by itself

VS Code builds a menu once, from what the provider returns, and has no way to change it while it is open. So the first answer is shown with an entry that says what to do. Nothing is kept by Vern between the two: PanGloss keeps the finished answer and gives it back at once when the menu is asked again.

## When it does not go as planned

- PanGloss stopped at its second time without finishing: you see the list it had, with no "Still looking" entry.
- You edited the word, or closed the file: nothing is shown for the old word and nothing is written to the Output.
- PanGloss does not send a first answer: one answer after `vern.spell.suggest.timeoutMs`, as before.

## Pictures

To be taken from the CI `screens` artifact (light and dark) when the pinned PanGloss sends first answers; the pin is not bumped by this change.

## Personas

- Writer: types prose in Tamil or Swahili, opens the menu on a flagged word. The entry says what to do in plain words; no new setting to learn.
- Linguist: checks many words in a row. The first answer arrives sooner than the whole search; the rest costs one choice. A gap: the menu cannot refresh itself (VS Code); noted above.
- Translator and Academic: no change unless they open the quick-fix menu.
