/** Layers a layout is read for; Caps Lock layers are not modelled. */
export type LayerName = "base" | "shift" | "altgr" | "altgr-shift";

/** Keys of one layer by ISO 9995 position (`E00`..`E13`, `D01`.., `C01`.., `B00`..): the typed text of each key. */
export type LayerKeys = Readonly<Record<string, string>>;

export interface KeyboardLayout {
  /** `fr-windows`, `keyman:basic_kbdfr`. */
  id: string;
  name: string;
  /** Data version: `42` (CLDR release), , or the Keyman keyboard's version. */
  version: string;
  /** `cldr:<layout>` or `keyman:<id>@<version>`: the `source` of the cost table. */
  source: string;
  /** sha256 (hex) of the file the layout was read from; the cache key of an imported keyboard. */
  sha256?: string;
  layers: Readonly<Partial<Record<LayerName, LayerKeys>>>;
}

/**
 * `pangloss.costTable/1` (PanGloss docs/formats/cost-table.md): sparse; listed pairs are cheaper than `defaultCosts`.
 * Keys are lowercase NFC letters with their marks.
 */
export interface CostTable {
  schema: "pangloss.costTable";
  schemaVersion: 1;
  id: string;
  version: string;
  source: string;
  defaultCosts: { sub: number; ins: number; del: number; trans: number };
  /** `sub[intended][typed]` (the keyboard geometry is symmetric, so both directions are listed). */
  sub: Record<string, Record<string, number>>;
  ins: Record<string, number>;
  del: Record<string, number>;
  /** `trans["xy"]`: typed xy, meant yx. Empty means `defaultCosts.trans`. */
  trans: Record<string, number>;
}
