// The environment of a process that takes pictures (#362): FONTCONFIG_FILE points at the conf that
// scripts/install-picture-fonts.sh wrote into the vern-owned font folder, so VS Code and the font check see the pinned
// Tamil fonts and no others. Nothing global changes. Without the folder: an error asking for the install.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** `required`: a missing install is an error; otherwise it is `{}` and the machine's own fonts are used. */
export function pictureFontsEnv(required) {
  const dir = process.env.VERN_PICTURE_FONTS ?? join(homedir(), ".cache", "vern-picture-fonts");
  const conf = join(dir, "fonts.conf");
  if (!existsSync(conf)) {
    if (!required) return {};
    throw new Error(`no picture fonts at ${dir}: run scripts/install-picture-fonts.sh first`);
  }
  return { FONTCONFIG_FILE: conf };
}
