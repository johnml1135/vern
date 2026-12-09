/** The one place the keyboard cost priors live. These are guesses to be replaced by typing data later. */
export const KEY_COSTS = {
  /** Substituting a key for an adjacent one on the same layer, at one key width; scaled by distance. */
  subAdjacent: 0.5,
  /** Inserting or deleting a grapheme the layout can type (a finger that slipped onto a neighbour). */
  indelKeyed: 0.6,
  /** The same physical key on another layer (Shift or AltGr forgotten or stuck). */
  layerSwitch: 0.6,
  /** Swapping two neighbouring keystrokes. */
  trans: 0.8,
  /** Farthest centre-to-centre distance, in key widths, still counted as adjacent. */
  maxNeighbourDistance: 1.5,
} as const;

/** What PanGloss charges for a pair the table does not list. */
export const DEFAULT_COSTS = { sub: 1, ins: 1, del: 1, trans: KEY_COSTS.trans } as const;

/** Bump when the priors or the geometry change, so cached tables rebuild. */
export const COST_MODEL_VERSION = 1;
