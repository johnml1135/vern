import { createHash } from "node:crypto";
import { KmxFileReader } from "@keymanapp/common-types";
import { KeyboardImportError, openZip } from "../zip.ts";
import { keyGrapheme } from "./cost-table.ts";
import type { KeyboardLayout, LayerKeys, LayerName } from "./types.ts";

// Compiled .kmx reading follows keymanapp/keyman common/web/types kmx.ts and kmx-file-reader.ts (MIT);
// the reader itself is @keymanapp/common-types.
const ISVIRTUALKEY = 0x4000;
const MODIFIERS = 0x00ff;
const CAPS_ON = 0x0100;
const RALT = 0x08;
const SHIFT = 0x10;
const LCTRL_LALT = 0x01 | 0x04;
const CTRL_ALT = 0x20 | 0x40;

/** US virtual key -> ISO position, with the base and Shift character Keyman passes through when no rule fires. */
const US: Record<number, { iso: string; base: string; shift: string }> = {
  192: { iso: "E00", base: "`", shift: "~" },
  49: { iso: "E01", base: "1", shift: "!" },
  50: { iso: "E02", base: "2", shift: "@" },
  51: { iso: "E03", base: "3", shift: "#" },
  52: { iso: "E04", base: "4", shift: "$" },
  53: { iso: "E05", base: "5", shift: "%" },
  54: { iso: "E06", base: "6", shift: "^" },
  55: { iso: "E07", base: "7", shift: "&" },
  56: { iso: "E08", base: "8", shift: "*" },
  57: { iso: "E09", base: "9", shift: "(" },
  48: { iso: "E10", base: "0", shift: ")" },
  189: { iso: "E11", base: "-", shift: "_" },
  187: { iso: "E12", base: "=", shift: "+" },
  219: { iso: "D11", base: "[", shift: "{" },
  221: { iso: "D12", base: "]", shift: "}" },
  220: { iso: "D13", base: "\\", shift: "|" },
  186: { iso: "C10", base: ";", shift: ":" },
  222: { iso: "C11", base: "'", shift: '"' },
  226: { iso: "B00", base: "\\", shift: "|" },
  188: { iso: "B08", base: ",", shift: "<" },
  190: { iso: "B09", base: ".", shift: ">" },
  191: { iso: "B10", base: "/", shift: "?" },
};
[..."QWERTYUIOP"].forEach((c, i) => {
  US[c.charCodeAt(0)] = {
    iso: `D${String(i + 1).padStart(2, "0")}`,
    base: c.toLowerCase(),
    shift: c,
  };
});
[..."ASDFGHJKL"].forEach((c, i) => {
  US[c.charCodeAt(0)] = {
    iso: `C${String(i + 1).padStart(2, "0")}`,
    base: c.toLowerCase(),
    shift: c,
  };
});
[..."ZXCVBNM"].forEach((c, i) => {
  US[c.charCodeAt(0)] = {
    iso: `B${String(i + 1).padStart(2, "0")}`,
    base: c.toLowerCase(),
    shift: c,
  };
});

function layerOf(mod: number): LayerName | undefined {
  const shift = (mod & SHIFT) !== 0;
  const rest = mod & ~SHIFT;
  if (rest === 0) return shift ? "shift" : "base";
  if (rest === RALT || rest === CTRL_ALT || rest === LCTRL_LALT || rest === (0x01 | 0x08))
    return shift ? "altgr-shift" : "altgr";
  return undefined;
}

export interface KeymanImport {
  layout: KeyboardLayout;
  /** sha256 of the .kmp, hex: the cache key. */
  sha256: string;
  /** The keyboard file inside the package. */
  file: string;
}

/**
 * Reads the base, Shift and AltGr layers of a Keyman package (.kmp bytes the user supplied) into a layout. Only
 * single-keystroke rules count (no context, one grapheme out); dead keys and sequences are ignored, so a keyboard
 * that is sequence-driven (no direct rules for the letter row) is refused with a clear message.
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
  const kmx = pick.read();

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

  const { layers, direct } = readKmx(kmx, pick.name);
  if (direct < 5)
    throw new KeyboardImportError(
      `${pick.name} has no direct key rules to read (a sequence-driven or mnemonic keyboard has no key layout)`,
    );
  const sha256 = createHash("sha256").update(buf).digest("hex");
  return {
    layout: {
      id: `keyman:${id}`,
      name,
      version,
      source: `keyman:${id}@${version}`,
      sha256,
      layers,
    },
    sha256,
    file: pick.name,
  };
}

function readKmx(
  kmx: Buffer,
  label: string,
): { layers: Partial<Record<LayerName, LayerKeys>>; direct: number } {
  let kb: ReturnType<KmxFileReader["read"]>;
  try {
    // A copy, so offsets in the file are offsets in the buffer.
    kb = new KmxFileReader().read(new Uint8Array(kmx));
  } catch (e) {
    throw new KeyboardImportError(
      `${label} is not a readable compiled Keyman keyboard (${(e as Error).message})`,
    );
  }
  const layers: Partial<Record<LayerName, Record<string, string>>> = {};
  let direct = 0;
  for (const group of kb.groups) {
    if (!group.fUsingKeys) continue;
    for (const k of group.keys) {
      if (!(k.ShiftFlags & ISVIRTUALKEY) || (k.ShiftFlags & CAPS_ON) !== 0) continue;
      if (k.dpContext && k.dpContext.length > 0) continue;
      const out = k.dpOutput ?? "";
      if (out.includes("￿")) continue; // dead key, store reference or other code, not plain text
      const pos = US[k.Key];
      const layer = layerOf(k.ShiftFlags & MODIFIERS);
      const g = keyGrapheme(out);
      if (!pos || !layer || !g) continue;
      layers[layer] ??= {};
      const map = layers[layer] as Record<string, string>;
      if (map[pos.iso] === undefined) direct++;
      map[pos.iso] ??= out.normalize("NFC");
    }
  }
  // A key with no rule types its US character.
  for (const pos of Object.values(US)) {
    layers.base ??= {};
    layers.shift ??= {};
    const base = layers.base;
    const shift = layers.shift;
    base[pos.iso] ??= pos.base;
    shift[pos.iso] ??= pos.shift;
  }
  return { layers, direct };
}
