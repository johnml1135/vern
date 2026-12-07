---
fwmd: 1
analysis: "en"
vernacular: "qaa"
writingSystems:
  en:
    lang: "en"
    dir: "ltr"
    font: "Charis SIL"
  qaa:
    lang: "qaa"
    dir: "ltr"
    font: "Doulos SIL"
---

# Phonology

## GDR-12 Nasal assimilation

### How it works

The prefix [N-]{.v} takes the place of articulation of the consonant after it. Before [p]{.v} it is [m]{.v}, before [t]{.v} it is [n]{.v}, and before [k]{.v} it is [ŋ]{.v}.

### Examples

::: {.interlinear}
word: [mpala tonu]{.v}
morphemes: [N-pala tonu]{.v}
gloss: PL-hand two
translation: two hands
:::

[(1)](/texts/Kuwento/3.2){.example guid=5b6c0e2a-1d3f-4c8e-9a71-0f2b3c4d5e6f}

### Grouping commands

```motif-query
id: nasal-prefix-forms
title: Forms with the nasal prefix
run: motif query forms --where kind=alternate --group letters.dropped
columns: form, gloss, count
sort: count desc
expect: at least 100
expect: 100..150 where kind=alternate
```

Saved 2026-12-01 from Baseline B-42; 3 rows in all; Motif recomputes this when shown.

| Form | Gloss | Count |
|---|---|---|
| [mpala]{.v} | hands | 41 |
| [ntalu]{.v} | stones | 33 |
| [ŋkaso]{.v} | fires | 27 |

```motif-show
query: nasal-prefix-forms
show: table
limit: 10
```

### Exceptions

- [N-]{.v} does not assimilate before [s]{.v}.
- Borrowed words keep the source consonant.

### Decisions

```motif-claim
id: nasal-before-stop
says: The prefix N- agrees in place with a following stop.
words: nasal-prefix-forms
expect: kind=alternate
never: kind=surface-error
support: 20
```

### Open questions

1. Does the rule apply across a word boundary?
2. What happens before a glottal stop?

### In the grammar

::: {custom-style=Example spaceBefore=6000}
\# is written as text inside a div.

[ntalu]{.v}
:::
