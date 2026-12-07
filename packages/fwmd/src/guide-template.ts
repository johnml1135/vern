// The Guide's fixed skeleton, vendored from Motif (read only) at a pinned commit:
//   src/SIL.Motif.Contract/Gdr/GdrTemplate.cs  (Headings, FramePartTitle, block tags)
//   src/SIL.Motif.Contract/Gdr/GuideFrame.cs   (Kinds)
// Refresh by re-reading those two files at a new sha and updating this file and VENDORED.md together.
export const GUIDE_TEMPLATE_SOURCE = "0ff64bb80a3354ea5c0a194aeec5f981affa9856";

/** The template headings in the order a section lists them (`GdrTemplate.Headings`). */
export const GUIDE_HEADINGS = [
  "How it works",
  "Examples",
  "Grouping commands",
  "Exceptions",
  "Decisions",
  "Open questions",
  "In the grammar",
] as const;

export const FRAME_PART_TITLE = "Frame";

/** The kinds of object the Frame names (`GuideFrame.Kinds`). */
export const FRAME_KINDS = ["word class", "slot", "class", "phoneme", "gloss"] as const;

/** A new Guide part with one section holding every template heading, as body text for `canonicalize`. */
export function sectionSkeleton(part: string, section: string): string {
  const heads = GUIDE_HEADINGS.map((h) => `### ${h}\n\n`).join("");
  return `# ${part}\n\n## ${section}\n\n${heads}`.trimEnd();
}

/** A new Frame part: one example bullet per kind. */
export function frameSkeleton(): string {
  const bullets = FRAME_KINDS.map((k) => `- Name (${k})`).join("\n");
  return `# ${FRAME_PART_TITLE}\n\n${bullets}`;
}
