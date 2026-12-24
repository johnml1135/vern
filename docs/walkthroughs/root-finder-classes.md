# Find roots, and see which classes each root can go in

For the Linguist who has a corpus with words the grammar does not know and wants to add the roots behind them. By the end you can read a row of the Root finder, see the classes PanGloss thinks the root fits (best first), and add it in the one you pick. The pictures use the public Tamil sample grammar and the generated test workspace.

## Before you start

- A grammar is open (the sample grammar is fine: **Vern: Download sample grammar...**).
- The Vern bar on the side shows **Root finder**. It needs the bundled PanGloss (v0.41.0 or later); with an older one it says it cannot offer root proposals yet.

## 1. Find roots

Open **Root finder** and press **Find roots**. Vern asks the grammar about the unknown words of your files, most frequent first, and fills the list while it works.

![The Root finder rows, each stem with its best class and the other classes, light theme](img/root-finder-classes.light.png)

![The same in the dark theme](img/root-finder-classes.dark.png)

**What you should see**

- One row per stem (not one per stem and class): the stem in bold, then its best class in a pill, then `also ...` with the other classes that fit it, then how many words and tokens it explains.
- The order of the classes is PanGloss's: fewest morphemes first, then the class with the most entries in the grammar. When several words offer the same stem, the class most of them put first leads.
- A stem that is a whole word (a name, say) is a row like any other.

**If it does not work**

- "This PanGloss does not offer root proposals yet": the binary is too old; use the bundled one.
- "PanGloss could not decide N words": the grammar ran out of time on them; they have no row. The rest is fine.

## 2. Add a root

Press the check mark on a row to add the stem in its best class. To use another class, open the row's pencil: the **Class** list starts with the classes PanGloss ranked for this stem, then the grammar's other classes. Pick one and press **Accept edited root**.

**What you should see**

- A note saying how many roots were added, and the words they explain leave the list once the grammar accepts them.
- "Nothing was written: those candidate roots were for a project the Root finder no longer shows": the view changed to another project as you pressed. Ticks and a half-typed edit are dropped when that happens, and a note says how many ticks and unfinished edit were cleared (naming the stem and any gloss you typed); find the roots again for the project you mean.
- "Added 2 roots to Swahili, the project shown before": you changed the language while an **Accept** was still writing. The roots are in that project's file; the note also says if PanGloss could not use any. A failed write, and **Ignore**, say the same way which project they were for.

## Which class is which

Each class is named the way the grammar names it (for example `class 9/10`; a class with no inflection class is named by its part of speech, followed in brackets by the features or MPR that set it apart from other classes of that part of speech, so `n [animate] (e.g. ...)` and `n (e.g. ...)` are told apart by the class and not only by their roots; lines that still read alike say how many entries each has: `n, 12 entries (e.g. ...)`; #398) and shows up to three roots that are already in it, so you can tell a noun class from another by the words in it. The Edit form's **Class** list and the **Other...** class picker both read this way, and no internal id is ever shown.

![The Quick Fix menu for an unknown word: Add "x" as a new word, each line naming the class and up to three of its roots](img/add-word-menu-roots.light.png)

![The same in the dark theme](img/add-word-menu-roots.dark.png)

![The class picker of Other...: each class with its roots](img/class-picker-roots.light.png)

![The same in the dark theme](img/class-picker-roots.dark.png)

**What you should see**

- Each line reads `Add "stem" as a new word: <class name> (e.g. root, root, root) (for linguists)`; a class with no roots yet reads as its name alone.
- In the class picker the roots come first in each line's detail, then the number of entries.

## Quick Fix

On a word the spell checker marks, **Add stem...** lines in the Quick Fix menu (up to three) now name the stem in each of its best classes, in PanGloss's order. The menu is unchanged otherwise.

## Who this is for

### Linguist
At the keyboard with a tam-sized grammar and tens of thousands of words: the list fills in chunks of 40 words and each row shows its classes at once, and the sample roots say what a class holds, so choosing a class needs no second step. Works. With two languages open, what she ticked for one never shows on the other (#654); the cost is that switching back loses the ticks. Gap: PanGloss's rank is not explained in the row; the order is only described here.

### Writer, Translator
Not touched. The Quick Fix menu has the same shape (a few "Add stem" lines marked "for linguists").

### Academic
Not touched.
