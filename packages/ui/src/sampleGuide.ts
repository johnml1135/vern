/** An original sample Guide section in fwmd, for tests and the harness. Not taken from any real project. */
export const sampleGuide = `---
fwmd: 1
vernacular: "qaa"
analysis: "en"
writing-systems:
  en:
    font: "Charis SIL"
    direction: ltr
  qaa:
    font: "Doulos SIL"
    direction: ltr
  ar:
    font: "Scheherazade New"
    direction: rtl
---

## GDR-7 Plural prefix

### How it works

The prefix [ba-]{.v} marks the plural. A loan such as [كتاب]{lang=ar} takes it too.

### Examples

\`\`\`{.gloss #ex-plural}
\\tx-qaa  bakhanhun bamoso
\\mb-qaa  ba-khanhu-n ba-moso
\\ge-en   PL-house-LOC PL-child
\\ft-en   'in the houses, the children'
\`\`\`

\`\`\`motif-query
id: plural-forms
title: Plural forms
run: motif query forms --where kind=plural
columns: form, gloss
expect: at least 3
\`\`\`

| Form | Gloss |
|---|---|
| [bamoso]{.v} | children |
| [bakhanhun]{.v} | in the houses |

\`\`\`motif-claim
id: plural-prefix
says: Every plural noun starts with ba-.
words: plural-forms
expect: kind=plural
\`\`\`
`;
