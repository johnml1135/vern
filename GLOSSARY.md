# Glossary

Terms as docs/design uses them. Terms only, no implementation.

**correction data**: What a user's accepted, rejected and free-typed choices teach about one language's typing errors. User-authored evidence, kept apart from the verdict cache. Avoid: "error corpus", "learning data".

**verdict cache**: The stored accepted and rejected verdicts for words, so a word is computed once per grammar version. Avoid: "word cache", "result cache".

**sample grammar**: A demo grammar from johnml1135/motif-sample-grammars, a separate download with its own data licence. Avoid: "demo pack" for the grammar itself.

**span**: A stretch of text in a document that carries one language set. Language is declared per span, never detected.

**language set**: The ordered list of languages a span may be in, usually two to four. Avoid: "language list", "locale".

**project**: A FieldWorks project: the lexicon and settings vern reads, never writes. Avoid: "workspace" for this; a workspace is the editor's folder.

**grammar**: The compiled description of one language's morphology that the engine uses to check and parse words. Avoid: "pack" except for the file that carries it.

**Grammar Guide**: The sections of prose in a FieldWorks project that explain the grammar's choices. Avoid: "Guide" alone where it could mean a user manual.

**Draft**: A Motif proposal for a change, started from a Grammar Guide section, which nothing applies until a person approves it.

**Apply**: The person's act, in Motif, of accepting a Draft so the change is made. Avoid: "commit", "merge".

**engine**: PanGloss, the parser and checker vern asks for every verdict. Avoid: "backend", "server" for this.
