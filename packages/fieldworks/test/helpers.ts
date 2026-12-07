import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const fixtures = join(here, "fixtures");
export const goldenDir = join(here, "golden");
export const repoDir = join(fixtures, "repo");

/** Copies the Demo fixture to a tmp project dir (the .fwdata name is not committed). */
export function makeProject(): { dir: string; fwdata: string; cache: string } {
  const root = mkdtempSync(join(tmpdir(), "vern-fw-"));
  const dir = join(root, "Demo");
  mkdirSync(dir);
  const fwdata = join(dir, "Demo.fwdata");
  cpSync(join(fixtures, "Demo", "Demo.fwdata.xml"), fwdata);
  cpSync(join(fixtures, "Demo", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
    recursive: true,
  });
  const cache = join(root, "cache");
  mkdirSync(cache);
  return { dir, fwdata, cache };
}

export const ids = {
  ba1: "e0000000-0000-0000-0000-000000000001",
  ba2: "e0000000-0000-0000-0000-000000000002",
  me: "e0000000-0000-0000-0000-000000000003",
  keAn: "e0000000-0000-0000-0000-000000000004",
  kitab: "e0000000-0000-0000-0000-000000000005",
};
