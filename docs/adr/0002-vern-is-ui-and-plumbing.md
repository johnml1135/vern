# 2. vern is UI and plumbing; everything else is a PanGloss issue

Date: 2026-12-15
Status: Accepted (owner decision, strengthened the same day)

## Context

Several vern features invite linguistic logic in TypeScript: fuzzy morpheme matching with a keyboard cost table (#293), ranking what affix comes next (#292), feature abbreviations and their full forms, and language routing. Writing these in vern is quick, but Motif and every other PanGloss consumer would then lack them or carry their own copy, and the copies would drift.

It already happened. By 2026-12-15 vern had built, in TypeScript, work that belongs to PanGloss (vern#448 lists the cleanup):
- a verdict cache and a suggestion cache;
- a "preparing / slow" grace policy, and a plan for a prebuild call and staged follow-up requests;
- word-list and FieldWorks `.dic` parsing, and NFC handling of word sets (removed once PanGloss v0.45.0 took word lists, `pangloss-word-lists/v2`, the `wordLists` op and `import-fieldworks-words`, sillsdev/PanGloss#1328);
- the hyphen join that decides what a word is;
- keyboard cost tables and their key-cost priors;
- a copy of a PanGloss grapheme rule to work around a refusal (removed once PanGloss v0.44.0 fixed it, sillsdev/PanGloss#1313).

Each was quicker than an issue at the time. Each made vern the place where spelling logic lived, and no other app could use it.

## Decision

vern is UI and plumbing only. Anything beyond UI or plumbing starts as a PanGloss issue, not as vern code.

**Plumbing** means:
- starting PanGloss and talking to it;
- the editor's text, positions and spans;
- files and folders, including storing bytes in a format PanGloss defines;
- settings;
- layout and drawing;
- following the languages a file or its markup declares, and reading the Unicode script of characters.

**Not plumbing**, so it goes to PanGloss:
- any cache of verdicts, suggestions or analyses beyond a render memo;
- what a word is: tokenising, joining or normalising words;
- word-list and dictionary formats;
- matching, ranking, filtering or generating candidates;
- costs and priors;
- feature sets and their full forms;
- guessing a language;
- timeouts, retries, staging and warm-up policy for engine work;
- any mirror of a PanGloss rule.

When vern needs one of these, the steps are:
1. Open an issue in sillsdev/PanGloss naming the op or field vern needs and why.
2. Link it from the vern issue and label that `waiting:pangloss`.
3. Ship the vern feature without it, or wait.

There is no "for now" copy in vern. A PanGloss bug is handled the same way: file it, and the vern feature waits rather than working around it. Screens that depend on a missing op wait for it rather than ship a stand-in (owner 2026-12-15: Build a Word and Find a Morpheme wait for sillsdev/PanGloss#1309 and #1310).

## Consequences

- A vern PR that adds logic beyond UI or plumbing is refused in review. The PR template asks for the PanGloss issue for anything near the line.
- Find a Morpheme's fuzzy matching is a PanGloss lexicon-search op, not a vern module. Build a Word's predictions come from sillsdev/PanGloss#1309, and feature full forms from sillsdev/PanGloss#1308.
- The code listed in vern#448 is deleted as each PanGloss issue lands, with no shim.
- Reading file formats (Markdown, USFM, JSON, code comments, the Guide) and serving an editor (document versions, scheduling, cancellation, a language server if one is ever used) are each app's plumbing, not PanGloss's (owner 2026-12-15). PanGloss is about writing, linguistics and translation; it does not take in USFM or source code, and it hosts no language server. Other apps (Machine and the like) already do their own format work.
- When in doubt, it is a PanGloss issue. A question to the PanGloss lead costs less than a second copy of a rule.
- Rejected: a vern-side matcher, cache or workaround "for now". It becomes a second implementation to keep in step, and it hides the need from PanGloss.
