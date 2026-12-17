# Glossary

Terms as docs/design uses them. Terms only, no implementation.

**correction data**: What a user's accepted, rejected and free-typed choices teach about one language's typing errors. User-authored evidence, kept apart from the verdicts PanGloss gives. Avoid: "error corpus", "learning data".

**sample grammar**: A demo grammar from johnml1135/motif-sample-grammars, a separate download with its own data licence. Avoid: "demo pack" for the grammar itself.

**span**: A stretch of text in a document that carries one language set. Declared languages (markup, front matter, folder map, settings) always win; detection only fills a gap.

**language set**: The ordered list of languages a span may be in, usually two to four. Avoid: "language list", "locale".

**project**: A FieldWorks project: the lexicon and grammar that vern reads and never writes. Avoid: "workspace" for this; a workspace is the editor's folder.

**grammar**: The description of one language's morphology, taken from a project, that the engine uses to check and parse words.

**dictionary pack**: A Hunspell dictionary vern can use for a language that has no grammar. Avoid: "pack" for a grammar.



**Draft**: A set of proposed changes to a project, prepared in Motif. Nothing in the project changes until a person Applies it.

**Apply**: The person's act, in Motif, of accepting a Draft so the change is made. Avoid: "commit", "merge".

**engine**: PanGloss, the parser and checker vern asks for every verdict. Avoid: "backend", "server" for this.

**Added stem**: A stem a person adds for a word the grammar does not recognize, with a word class from the grammar and an optional gloss. A name is an Added stem in a proper-noun class. All of a grammar's Added stems are kept in one roots file, the file handed to Motif. Avoid: "name list", "supplied root", "user dictionary".

## Lexicon and words

**sense**: One meaning of a lexicon entry, with its own **gloss** and its own grammatical analysis (category, slot, **features**). Avoid: "entry" when one meaning is meant.

**morpheme pick**: The choice of one **sense** of one lexicon entry in a picker: the form, the gloss and the analysis come together. A picker lists one row per sense. Avoid: "entry pick", "MSA pick".

**gloss**: The text a linguist wrote for a **sense**, such as "go" or "3SG.M". Avoid: using it for a **feature**.

**feature**: A value from the grammar's feature system, such as first person or singular, shown by its abbreviation and always drawn differently from a **gloss**. Its full form comes from the engine's standard set. Avoid: "label", "tag".

**Build a Word**: Making one valid word by choosing a root and then inflectional affixes one at a time (later, by choosing **glosses** and **features**), with the **engine** giving the surface form after each step. It explores the grammar; it does not **collect**. Derivation and compounds are not part of it. Avoid: "word generator".

**collect**: To keep words and data in the workspace for a person to take into Motif, where they may become a **Draft**. vern never changes the **project** or the **grammar pack**. Avoid: "save to the lexicon", "add to the project".


**grammar pack**: The compiled **grammar** file the **engine** reads (`.pgpack`). Built from a **project**, never written by vern. Avoid: "pack" alone, "dictionary".

## Document checking

**block**: A structural chunk of a document (such as a Markdown paragraph or fence, or a USFM paragraph) used as the unit of reading and checking. A block may contain zero or more **spans** and is identified by its text and what it depends on. Avoid: "chunk", "slice", "segment".

**verdict**: The **engine**'s answer for a single word (such as accepted, misspelled, wrong-script, or incomplete). Avoid: "finding", "result".

**finding**: A surfaced spelling issue at a position in a **block**, derived from a finished **verdict** and kept only while the document is open. Avoid: "verdict", "error", "diagnostic".

**render memo**: The in-memory **findings** kept for the **blocks** of one open document so the editor can draw marks and show the known-word share without re-asking the **engine** on every edit. Never stored on disk; dropped when the block or document closes or the **grammar stamp** changes. Avoid: "verdict cache", "spell cache".

**grammar stamp**: A token from the **engine** that changes whenever the loaded **grammar**, **Added stems**, or engine state that can affect **verdicts** changes, invalidating open-document **render memos**. Avoid: "fingerprint" (for the live stamp), "version".

**typing hold-back**: Hiding a **finding**'s mark while a person is actively editing that word, without discarding the underlying **finding**. Avoid: "caret suppression".
