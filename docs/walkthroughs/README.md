# Walkthroughs

A walkthrough is the page a person reads to learn one thing Vern does: the steps they take, a picture of what they see at each step, and what to do when it does not go as planned. Every pull request that changes what a user sees or does ships one (see "Definition of done" in [AGENTS.md](../../AGENTS.md)). Write in the plain words of the person at the keyboard ([personas](../personas.md)), not the words of the code: a Writer has never heard of a "parse" or a "serve".

- [Pick the sample grammar again, and search for the right thing](sample-and-search-hints.md)
- [Find a morpheme by form, gloss, feature, or slot](find-a-morpheme.md)
- [Build a word from a root and affixes](build-a-word.md)
- [Read and edit a file in Interlinear Mode](interlinear-mode.md)
- [See a stem you added in the analysis of a word](added-stem-in-analysis.md)
- [A slow word: "Still looking..." in the quick-fix menu](staged-suggest.md)
- [Spell check a Tamil file](spell-check-tamil.md), the worked example to copy
- [Spell check Markdown, USFM and other files](spell-check-more-files.md)
- [Every unrecognized word of a folder](folder-unknown-words.md)
- [See which letter does not belong, and fix a look-alike](wrong-script-letters.md)
- [When spelling suggestions stop with a warning](suggest-refused.md)
- [Find roots, and see which classes each root can go in](root-finder-classes.md)
- [Decide what counts as a word: Vern: Text Policy](text-policy.md)
- [Read and write Markdown in your project's writing systems](fwmd-writing-systems.md)
- [Check words in FieldWorks Markdown's Rich Text Editor](fwmd-rich-editor.md)
- [Pick a gloss or a morpheme from your dictionary](fwmd-pickers.md)
- [Work in two languages: add a second FieldWorks project](add-a-second-project.md)
- [Tell apart two projects with the same name](same-name-projects.md)
- [Keep the words you accepted in version 0.4.0](keep-your-words.md)

## How to write one

1. Copy [the template](#template) to `docs/walkthroughs/<feature>.md`.
2. Run the integration suite under a virtual display (below) or let CI run it, and take the pictures from its output. Add the shots for your feature to `packages/vscode/test/integration/integration.test.ts` with `takeScreenshot("<feature>-<step>", { theme: "both" })`. The helper is `packages/vscode/test/suite/screenshot.ts`.
3. Crop each picture to the VS Code window, reduce it to a palette of 128 colours so it stays small (see "Refreshing the pictures"). Commit it to `docs/walkthroughs/img/`.
4. Write each step as: what you do, the picture, **What you should see**, and what happens when it does not work (the file is skipped, the grammar says no, the engine is not ready).
5. Add the persona section, and file an issue for every gap you find.

Pictures use public data only: the pinned tam sample grammar (`vern-sample.pin.json`), the words of the generated test workspace, or the fixtures under `packages/*/test`. A picture of anything else (a real FieldWorks project, a private grammar guide) stays in `vern-notes/`.

## Refreshing the pictures from CI

A local integration run writes its pictures to `test-results/screens/` in the worktree, and `stile worktree remove` deletes that folder with the worktree. Copy the pictures you want into `docs/walkthroughs/img/` (and commit them) before you remove the worktree.

A CI run whose `integration` job ran uploads the pictures its suite took as the artifact `screens` (`test-results/screens/`, light and dark where a test asks for both). A run that skipped it has none: use the run its `plan` summary names as the proof ([testing.md](../testing.md), "What a CI run runs"). To refresh a walkthrough:

```sh
gh run download <run id> -n screens -D /tmp/screens
# a screen picture is the whole window: crop it to the line and the popup, no frame (these offsets fit a 1600x1000 local screen)
magick /tmp/screens/spell-tamil-hover.light.png -crop 900x190+430+120 +repage -colors 128 docs/walkthroughs/img/spell-tamil-hover.light.png
# the same for .dark; the Quick Fix menu pictures use -crop 900x360+430+120 (the editor line and the menu, no black frame)
```

Locally, the same pictures come from `d=$(mktemp -d -p /dev/shm); VERN_XVFB_FBDIR=$d xvfb-run -a -s "-screen 0 1440x900x24 -nocursor -fbdir $d" npm run test:integration; rm -r $d` after `node scripts/fetch-pangloss.mjs linux-x64` and `scripts/install-picture-fonts.sh`. Never run it on `DISPLAY=:0` (on WSL that opens windows on your desktop; the helper refuses). The helper reads the screen from Xvfb's framebuffer file, so it needs `VERN_XVFB_FBDIR` and `-fbdir` and no ImageMagick (cropping, above, does). The Tamil pictures need the pinned fonts that script installs, or they show boxes. CI does the same. A virtual display bigger than 1440x900 leaves black margins to crop.

## Template

```markdown
# <What the person wants to do>

<One or two lines: who this is for and what they will have at the end. Name the data the pictures use.>

## Before you start

- <what must be open or picked>

## 1. <First step, as the person says it>

<What they do.>

![<what the picture shows>](img/<feature>-<step>.png)

**What you should see**

- <the result, in their words>
- <what the status bar or the list says>

**If it does not work**

- <the skip or failure case and what to do>

## In the dark theme

![...](img/<feature>-<step>.dark.png)

## Who this is for

### Linguist
### Writer
### Translator
### Academic
<only the personas the feature touches: who is at the keyboard, the size of their data, whether the steps above work for them, and the issues filed for the gaps>
```
