Closes #

<!-- Lede first: what is now true, in a few lines. Then the sections below. -->

## UI and plumbing only (ADR 0002)

- [ ] This PR adds no logic beyond UI or plumbing: no cache of engine answers, no word, word-list, matching, ranking, cost or timing rule, no copy of a PanGloss rule. Anything near the line has a sillsdev/PanGloss issue, linked here: 

## Definition of done

A PR that changes what a user sees or does ships all four (AGENTS.md, "Definition of done"); a reviewer holds one that lacks them. Tick each, or write why it does not apply (a refactor with no visible change, say).

- [ ] **Integration test** on real-sized data, asserting outcomes (the tam sample, the generated corpus; `packages/vscode/test/integration/`): 
- [ ] **Pictures** of the feature in a real VS Code window, light and dark where colour matters, before and after where something changed (`docs/walkthroughs/img/`, public data only): 
- [ ] **Walkthrough** with the pictures and the failure cases, in plain words (`docs/walkthroughs/<feature>.md`): 
- [ ] **Persona review** below, one section per persona the feature touches

## Persona review

<!-- For each persona the feature touches (docs/personas.md): who is at the keyboard, the size of their data, whether the walkthrough works for them, and the issue filed for each gap. -->

### Linguist

### Writer

### Translator

### Academic

## Checks run

<!-- npm run check:quick; CI (job names and run), which runs the full check, vscode and integration suites; anything not run, and why. -->
