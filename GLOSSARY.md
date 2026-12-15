# Glossary

Terms as docs/design uses them. Terms only, no implementation.

**correction data**: What a user's accepted, rejected and free-typed choices teach about one language's typing errors. User-authored evidence, kept apart from the verdict cache. Avoid: "error corpus", "learning data".

**verdict cache**: The stored accepted and rejected verdicts for words, so a word is computed once per grammar version. Avoid: "word cache", "result cache".

**sample grammar**: A demo grammar from johnml1135/motif-sample-grammars, a separate download with its own data licence. Avoid: "demo pack" for the grammar itself.

**span**: A stretch of text in a document that carries one language set. Declared languages (markup, front matter, folder map, settings) always win; detection only fills a gap.

**language set**: The ordered list of languages a span may be in, usually two to four. Avoid: "language list", "locale".

**project**: A FieldWorks project: the lexicon, grammar, texts and Grammar Guide that vern reads and never writes. Avoid: "workspace" for this; a workspace is the editor's folder.

**grammar**: The description of one language's morphology, taken from a project, that the engine uses to check and parse words.

**dictionary pack**: A Hunspell dictionary vern can use for a language that has no grammar. Avoid: "pack" for a grammar.

**Grammar Guide**: The sections of prose in a FieldWorks project that explain the grammar's choices. Avoid: "Guide" alone where it could mean a user manual.

**Guide working copy**: The file in the workspace that vern writes from a Guide section (or a template), so a person can edit it with checks and preview. Nothing in it goes into FieldWorks. Avoid: "draft" for this; a Draft is Motif's.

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

**new picture**: A picture in a **Guide working copy** that has no FieldWorks GUID yet, because a person added it there. It is a valid picture; FieldWorks gives it a GUID when the Guide goes back in. Avoid: "unlinked image".

**grammar pack**: The compiled **grammar** file the **engine** reads (`.pgpack`). Built from a **project**, never written by vern. Avoid: "pack" alone, "dictionary".
