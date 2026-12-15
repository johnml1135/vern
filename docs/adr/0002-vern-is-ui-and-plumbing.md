# 2. vern is UI and plumbing; the linguistics lives in PanGloss

Date: 2026-12-15
Status: Accepted (owner decision)

## Context

Several vern features invite linguistic logic in TypeScript: fuzzy morpheme matching with a keyboard cost table (#293), ranking what affix comes next (#292), feature abbreviations and their full forms, and language routing. Writing these in vern is quick, but Motif and every other PanGloss consumer would then lack them or carry their own copy, and the copies would drift.

## Decision

vern is UI and plumbing only. Matching, ranking, generation, feature sets and any other linguistic judgement come from PanGloss (the **engine**). vern asks, shows and routes. When vern needs a judgement PanGloss lacks, vern files a PanGloss issue and ships without the feature, or with a plain, unranked version, until PanGloss has it.

## Consequences

- Find a Morpheme's fuzzy matching is a PanGloss lexicon-search op, not a vern module. Build a Word's predictions come from sillsdev/PanGloss#1309, and feature full forms from sillsdev/PanGloss#1308.
- vern keeps logic that is about the editor or the workspace: text positions, spans, files, settings, layout.
- A vern PR that adds linguistic rules in TypeScript is refused in review, and the rule goes to PanGloss instead.
- Rejected: a vern-side matcher "for now", which would become a second implementation to keep in step.
