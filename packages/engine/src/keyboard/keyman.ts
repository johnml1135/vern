import { createHash } from "node:crypto";
import { KMX_MAX_BYTES } from "../types.ts";
import { KeyboardImportError, openZip } from "../zip.ts";

/**
 * A Keyman package the user supplied, unzipped. Vern reads the package (`.kmp`, a ZIP) and its `kmp.json`; the
 * compiled keyboard (`.kmx`) is read by PanGloss's `keyboardCostTable` (`kmx`, #1392), never here.
 */
export interface KeymanImport {
  /** The keyboard's id: the `.kmx` file name without its extension. A setting names it `keyman:<id>`. */
  id: string;
  /** The package's display name (`kmp.json`), else the id. */
  name: string;
  /** The package's version (`kmp.json`), else `0`; it becomes the table's `source` (`keyman:<id>@<version>`). */
  version: string;
  /** The compiled keyboard, untouched. */
  kmx: Buffer;
  /** sha256 of the .kmp, hex: tells two different packages with one id and version apart. */
  sha256: string;
  /** The keyboard file inside the package. */
  file: string;
}

/** The longest `keyboardId` and `keyboardVersion` PanGloss takes; neither may hold a control character or `@`. */
const ID_MAX = 64;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the PanGloss rule is exactly "no control characters"
const REFUSED_IN_ID = /[\u0000-\u001f\u007f@]/;

/** A version PanGloss accepts: `kmp.json` text with the characters it refuses replaced and cut to 64. */
function versionOf(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: as above
  const v = raw.replace(/[\u0000-\u001f\u007f@]/g, "_").slice(0, ID_MAX);
  return v === "" ? "0" : v;
}

/**
 * Unzips a Keyman package (.kmp bytes the user supplied) and returns its compiled keyboard with the metadata of
 * `kmp.json`. Nothing about the keyboard's keys is read here: whether it types a layout PanGloss can use (a
 * sequence-driven keyboard such as `sil_ipa` recovers no keys) is known only from PanGloss's `kmx` answer.
 * Throws `KeyboardImportError` for what is not a safe package with a keyboard in it.
 */
export function importKmp(bytes: Uint8Array, opts: { keyboard?: string } = {}): KeymanImport {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = openZip(buf);
  const kmxs = entries.filter(
    (e) => e.name.toLowerCase().endsWith(".kmx") && !e.name.includes("/"),
  );
  const pick = opts.keyboard ? kmxs.find((e) => e.name === `${opts.keyboard}.kmx`) : kmxs[0];
  if (!pick)
    throw new KeyboardImportError(
      kmxs.length === 0
        ? "the package contains no compiled keyboard (.kmx)"
        : `no keyboard ${opts.keyboard} in the package (has ${kmxs.map((e) => e.name).join(", ")})`,
    );
  const id = pick.name.replace(/\.kmx$/i, "");
  if (id === "" || id.length > ID_MAX || REFUSED_IN_ID.test(id))
    throw new KeyboardImportError(
      `${pick.name} cannot be used: a keyboard id is 1 to ${ID_MAX} characters with no control character or @`,
    );
  const kmx = pick.read();
  if (kmx.length > KMX_MAX_BYTES)
    throw new KeyboardImportError(
      `${pick.name} is larger than ${KMX_MAX_BYTES / 1024} KiB, the most PanGloss reads`,
    );

  let version = "0";
  let name = id;
  const info = entries.find((e) => e.name === "kmp.json");
  if (info) {
    try {
      const j = JSON.parse(info.read().toString("utf8")) as {
        info?: { version?: { description?: string }; name?: { description?: string } };
      };
      version = j.info?.version?.description?.trim() || version;
      name = j.info?.name?.description?.trim() || name;
    } catch {
      // kmp.json only labels the keyboard; the .kmx is what matters.
    }
  }
  return {
    id,
    name,
    version: versionOf(version),
    kmx,
    sha256: createHash("sha256").update(buf).digest("hex"),
    file: pick.name,
  };
}
