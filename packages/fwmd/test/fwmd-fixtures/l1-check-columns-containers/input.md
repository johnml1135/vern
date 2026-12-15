---
fwmd: 1
analysis: en
writing-systems:
  en: {}
---

> A quote with a bad span: [a]{lang=a_b}

- A list item with [b]{lang=c_d}
- and [c]{.v}

| Cell | Other |
|---|---|
| [d]{lang=e_f} | [e]{lang=g_h} |

# A heading [f]{lang=i_j}

::: {lang=k_l}
A div with a bad tag, and a span with an undeclared one: [g]{lang=fr}
:::

::: v
A div whose class has no vernacular.
:::

A span over two lines [that
continues]{lang=m_n} and then more [h]{.a .v}
