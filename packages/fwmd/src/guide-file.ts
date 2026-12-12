// What makes a file a Guide file. Every part of vern that asks (the language contribution, the preview button, the
// extractor, the language host, the searchable formats, the Guide's own queries) takes the answer from here.

/** Motif's spec: a Guide, whether a working copy or an export, is a `.fw.md` file. There is no other spelling. */
export const GUIDE_EXTENSION = ".fw.md";

/** Whether a path (either separator, any case) names a Guide file. */
export const isGuideFile = (path: string): boolean => path.toLowerCase().endsWith(GUIDE_EXTENSION);
