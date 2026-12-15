# 2. vern is UI and plumbing; the linguistics lives in PanGloss

Date: 2026-12-15
Status: Accepted (owner decision)

## Context

Several vern features invite linguistic logic in TypeScript: fuzzy morpheme matching with a keyboard cost table (#293), ranking what affix comes next (#292), feature abbreviations and their full forms, and language routing. Writing these in vern is quick, but Motif and every other PanGloss consumer would then lack them or carry their own copy, and the copies would drift.

## Decision

vern is UI and plumbing only. Matching, ranking, generation, feature sets and any other linguistic judgement come from PanGloss (the **engine**). vern asks, shows and routes. When vern needs a judgement PanGloss lacks, vern files a PanGloss issue and ships without the feature until PanGloss has it. Screens that depend on such an op wait for it rather than ship a stand-in (owner 2026-12-15: Build a Word and Find a Morpheme wait for sillsdev/PanGloss#1309 and #1310).

## Consequences

- Find a Morpheme's fuzzy matching is a PanGloss lexicon-search op, not a vern module. Build a Word's predictions come from sillsdev/PanGloss#1309, and feature full forms from sillsdev/PanGloss#1308.
- vern keeps logic that is about the editor or the workspace: text positions, spans, files, settings, layout. Reading the Unicode script of characters and following the languages a file or markup declares are plumbing and stay in vern; choosing a language from what the text looks like is a judgement and belongs to PanGloss (#20).
- A vern PR that adds linguistic rules in TypeScript is refused in review, and the rule goes to PanGloss instead.
- Rejected: a vern-side matcher "for now", which would become a second implementation to keep in step.
