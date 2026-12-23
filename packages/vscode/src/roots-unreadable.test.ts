import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyDocument, serializeLexiconDocument } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { unreadableRoots } from "./roots-send.ts";

const root = mkdtempSync(join(tmpdir(), "vern-unreadable-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("unreadableRoots", () => {
  it("says which roots file cannot be read, once until it reads again (#695)", () => {
    const said: string[] = [];
    const tell = unreadableRoots((m) => said.push(m));
    const path = join(root, ".pangloss", "roots.ta.json");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const write = (text: string) => {
      writeFileSync(path, text);
      tell(path);
    };
    write("<<<<<<< ours");
    write("<<<<<<< ours\n=======");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /^Vern: \.pangloss\/roots\.ta\.json cannot be read.*invalid lexicon JSON/,
    );
    write(serializeLexiconDocument(emptyDocument("g", "", null)));
    write("{");
    expect(said).toHaveLength(2);
    rmSync(path);
    tell(path);
    write("{");
    expect(said).toHaveLength(3);
  });

  it("says it at once of a file that already cannot be read when the window opens", () => {
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(join(root, ".pangloss", "roots.ta.json"), "{");
    writeFileSync(join(root, ".pangloss", "notes.json"), "{");
    const said: string[] = [];
    const tell = unreadableRoots((m) => said.push(m), root);
    expect(said).toHaveLength(1);
    tell(join(root, ".pangloss", "roots.ta.json"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("roots.ta.json");
  });
});
