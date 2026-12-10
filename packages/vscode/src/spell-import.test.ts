import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IgnoreLists, wordsFilePath } from "./spell-ignore.ts";
import { importFieldWorksWords } from "./spell-import.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-import-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("importing FieldWorks added words", () => {
  it("writes each project language's words to .pangloss/words.<lang>.txt and leaves other files alone", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "3\nXXPatternWordDoNotDeleteXX/C\nchenchihi\nembunduki\n");
    writeFileSync(join(fw, "fil_Latn_PH.dic"), "2\nXXPatternWordDoNotDeleteXX/C\nbahay\n");
    writeFileSync(join(fw, "foo.dic"), "2\nXXPatternWordDoNotDeleteXX/C\ndebris\n");
    const words = new IgnoreLists("words");
    const done = await importFieldWorksWords({
      dir: fw,
      root,
      languages: ["ngq", "fil-Latn-PH", "swh"],
      words,
    });
    expect(done).toEqual([
      { lang: "ngq", file: "ngq.dic", total: 2, added: 2 },
      { lang: "fil-Latn-PH", file: "fil_Latn_PH.dic", total: 1, added: 1 },
    ]);
    expect(readFileSync(wordsFilePath(root, "ngq"), "utf8")).toBe("chenchihi\nembunduki\n");
    expect(readFileSync(wordsFilePath(root, "fil-Latn-PH"), "utf8")).toBe("bahay\n");
  });

  it("adds only the new words on a second import", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\na\n");
    const words = new IgnoreLists("words");
    await importFieldWorksWords({ dir: fw, root, languages: ["ngq"], words });
    mkdirSync(fw, { recursive: true });
    writeFileSync(join(fw, "ngq.dic"), "3\nXXPatternWordDoNotDeleteXX/C\na\nb\n");
    const again = await importFieldWorksWords({ dir: fw, root, languages: ["ngq"], words });
    expect(again[0]?.added).toBe(1);
    expect(readFileSync(wordsFilePath(root, "ngq"), "utf8")).toBe("a\nb\n");
  });

  it("fails loudly when the FieldWorks folder is missing", async () => {
    await expect(
      importFieldWorksWords({
        dir: join(tmp(), "nope"),
        root: tmp(),
        languages: ["ngq"],
        words: new IgnoreLists("words"),
      }),
    ).rejects.toThrow(/ENOENT/);
  });

  it("also writes the default vernacular language's words where a span with no declared language reads them", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\nchenchihi\n");
    writeFileSync(join(fw, "swh.dic"), "2\nXXPatternWordDoNotDeleteXX/C\nkitabu\n");
    await importFieldWorksWords({
      dir: fw,
      root,
      languages: ["ngq", "swh"],
      defaultLanguage: "ngq",
      words: new IgnoreLists("words"),
    });
    expect(readFileSync(wordsFilePath(root, undefined), "utf8")).toBe("chenchihi\n");
    expect(readFileSync(wordsFilePath(root, "swh"), "utf8")).toBe("kitabu\n");
  });
});
