// A large FieldWorks Markdown document made only of public text: the packages/fwmd test guides, repeated as new
// records (each with its own record path and guid) until the text is `bytes` long. Used by the tests and the harness.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Run from the repository root (the tests and the harness commands do).
const guides = join(process.cwd(), "packages/fwmd/test/guides");

const GUIDES = ["export-small", "mixed-scripts", "phonology"];

/** @param {number} bytes target size @returns {string} */
export function largeDoc(bytes) {
  const parts = GUIDES.map((g) => readFileSync(join(guides, `${g}.fw.md`), "utf8"));
  let out = "";
  let n = 0;
  while (out.length < bytes) {
    for (const part of parts) {
      n++;
      out += part
        .replace(/record: "\/lists\/GDR\/GDR-\d+"/g, () => `record: "/lists/GDR/GDR-${n}"`)
        .replace(
          /^guid: .*$/gm,
          () => `guid: ${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`,
        )
        .replace(/^parent: .*$/gm, 'parent: ""');
      if (!out.endsWith("\n")) out += "\n";
      out += "\n";
    }
  }
  return out;
}
