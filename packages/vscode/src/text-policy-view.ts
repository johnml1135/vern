import {
  type Equivalence,
  type ListDelta,
  type ListDeltas,
  type ListEdit,
  NON_WORD_RULE_KEYS,
  type NonWordRuleKey,
  type PolicyListField,
  type PolicyOrigin,
  type TextPolicyOutcome,
} from "@vern/engine";

/**
 * What the **Text Policy** picker says about PanGloss's effective `pangloss-text-policy/v1`. No `vscode` here, so it is
 * tested without a window. Wording follows docs/GLOSSARY.md: the person sees "switches" and "where it comes from", never
 * layers or TOML keys, except where they are told which file to open.
 */
export const RULE_TEXT: Record<NonWordRuleKey, { label: string; example: string }> = {
  allCaps: { label: "ALL-CAPS words", example: "NASA, UNICEF" },
  camelCase: { label: "camelCase words", example: "iPhone, WordPress" },
  digitMixed: { label: "Letters mixed with digits", example: "abc123, 3rd" },
  emails: { label: "Email addresses", example: "name@example.org" },
  emojiMixed: { label: "Emoji mixed with letters", example: "hello😀" },
  hashtags: { label: "#hashtags", example: "#translation" },
  mentions: { label: "@mentions", example: "@username" },
  noLetter: { label: "Words with no letter in them", example: "123, --, ©" },
  pathsAndDates: { label: "File paths and dates", example: "C:\\Users\\me, 2026-12-19" },
  snakeCase: { label: "snake_case words", example: "file_name" },
  urls: { label: "Web addresses", example: "https://example.org" },
};

/** Where a value comes from, in words for the person. */
export const ORIGIN_TEXT: Record<PolicyOrigin, string> = {
  default: "PanGloss's default",
  pgpack: "the language pack",
  workspace: "this workspace's file",
  request: "this request",
};

export interface RuleRow {
  key: NonWordRuleKey;
  label: string;
  on: boolean;
  origin: PolicyOrigin;
  /** `on` or `off`, then where it comes from. */
  description: string;
  detail: string;
  /** Set only for a language PanGloss does not hold: the file says nothing about this switch. */
  unset?: boolean;
}

/** One row per switch, in the order PanGloss lists them. */
export function ruleRows(o: TextPolicyOutcome): RuleRow[] {
  return NON_WORD_RULE_KEYS.map((key) => {
    const on = o.policy.nonWordRules[key];
    const origin = o.provenance.nonWordRules[key];
    return {
      key,
      label: RULE_TEXT[key].label,
      on,
      origin,
      description: `${on ? "on" : "off"} · from ${ORIGIN_TEXT[origin]}`,
      detail: `Not flagged as misspelled when on, e.g. ${RULE_TEXT[key].example}`,
    };
  });
}

/**
 * The switches of a language PanGloss does not hold in this session (a vernacular language other than the project's
 * default): only what the file itself sets. A key the file leaves out is "not set in this file": no value is worked
 * out here, because the value PanGloss will use (its default, a language pack's baseline) is PanGloss's to answer.
 */
export function fileRuleRows(file: Partial<Record<NonWordRuleKey, boolean>>): RuleRow[] {
  return NON_WORD_RULE_KEYS.map((key) => {
    const set = file[key];
    return {
      key,
      label: RULE_TEXT[key].label,
      on: set ?? false,
      origin: "workspace" as PolicyOrigin,
      unset: set === undefined,
      description:
        set === undefined ? "not set in this file" : `${set ? "on" : "off"} · set in this file`,
      detail:
        set === undefined
          ? `PanGloss decides this until the file sets it. Not flagged as misspelled when on, e.g. ${RULE_TEXT[key].example}`
          : `Not flagged as misspelled when on, e.g. ${RULE_TEXT[key].example}`,
    };
  });
}

/** The line at the top of the picker for such a language. */
export function fileSummaryLine(tag: string, hasFile: boolean): string {
  return `Text policy for ${tag}: ${hasFile ? `.pangloss/text-policy.${tag}.toml` : "no file yet"}; PanGloss applies the file once it has a session for ${tag}.`;
}

export interface InfoRow {
  label: string;
  value: string;
  origin: PolicyOrigin;
}

/** The parts of the policy Vern shows but does not edit: change them in the file. The lists have their own rows. */
export function infoRows(o: TextPolicyOutcome): InfoRow[] {
  const { policy: p, provenance: v } = o;
  const n = p.normalization as { unicode?: unknown; casePolicy?: unknown };
  const o2 = (part: Record<string, PolicyOrigin>, key: string): PolicyOrigin =>
    part[key] ?? "default";
  return [
    { label: "Language", value: p.language ?? "any", origin: v.language },
    {
      label: "Unicode form",
      value: String(n.unicode ?? "nfc"),
      origin: o2(v.normalization, "unicode"),
    },
    {
      label: "Capital letters",
      value: String(n.casePolicy ?? "preserve"),
      origin: o2(v.normalization, "casePolicy"),
    },
    ...(p.pack.url
      ? [{ label: "Language pack", value: p.pack.url, origin: o2(v.pack, "url") }]
      : []),
  ];
}

/** The line at the top of the picker. */
export function summaryLine(o: TextPolicyOutcome, tag: string): string {
  const file = o.hasWorkspaceOverride
    ? `.pangloss/text-policy.${tag}.toml is in force`
    : "no workspace file (PanGloss's defaults)";
  return `Text policy for ${tag}: ${file}${o.hasPgpackBaseline ? ", with a language-pack baseline" : ""}.`;
}

/** The three lists the picker edits, by the name `TextPolicyEdit` uses. */
export type ListId = PolicyListField | "equivalences";

export const LIST_TEXT: Record<
  ListId,
  { label: string; one: string; addLabel: string; prompt: string }
> = {
  joiners: {
    label: "Word-joining characters",
    one: "character",
    addLabel: "Add a word-joining character",
    prompt: "A character that stays inside a word, such as ' in n'gombe. Press Enter to add it.",
  },
  equivalences: {
    label: "Equivalent spellings",
    one: "rule",
    addLabel: "Add an equivalent spelling",
    prompt: "",
  },
  contactLanguages: {
    label: "Other languages mixed in",
    one: "language",
    addLabel: "Add a language mixed in",
    prompt: "The language code of text that is mixed in, such as en. Press Enter to add it.",
  },
};

/** The order the lists are shown in. */
export const LIST_IDS: readonly ListId[] = ["joiners", "equivalences", "contactLanguages"];

export interface ListRow {
  id: ListId;
  label: string;
  /** What the list holds now (or, for a language PanGloss does not hold, what this file does to it). */
  value: string;
  /** Absent for a language PanGloss does not hold: the file says, PanGloss decides. */
  origin?: PolicyOrigin;
  /** The file writes this list as a full array or `replace` list (replacing the lower layers). */
  fullList?: boolean;
  /** The file writes this list another way; the row shows it and says to change it in the file. */
  byHand?: boolean;
}

const list = (v: readonly string[] | undefined): string =>
  v && v.length > 0 ? v.join(" ") : "none";

/** A rule as one line: `id: from → to (note)`. */
export function equivalenceText(r: Equivalence): string {
  return `${r.id}: ${r.from} → ${r.to}${r.note ? ` (${r.note})` : ""}`;
}

/** The effective rules, read defensively: PanGloss's answer for `normalization.equivalences` is kept as sent. */
export function effectiveEquivalences(o: TextPolicyOutcome): Equivalence[] {
  const v = (o.policy.normalization as { equivalences?: unknown }).equivalences;
  if (!Array.isArray(v)) return [];
  return v.flatMap((r): Equivalence[] => {
    const x = r as Partial<Equivalence> | null;
    return x && typeof x.id === "string" && typeof x.from === "string" && typeof x.to === "string"
      ? [
          {
            id: x.id,
            from: x.from,
            to: x.to,
            ...(typeof x.note === "string" ? { note: x.note } : {}),
          },
        ]
      : [];
  });
}

/** The list rows for the language PanGloss holds: the effective values and where each list comes from. */
export function listRows(o: TextPolicyOutcome, deltas: ListDeltas): ListRow[] {
  const { policy: p, provenance: v } = o;
  const origin = (part: Record<string, PolicyOrigin>, key: string): PolicyOrigin =>
    part[key] ?? "default";
  const eq = effectiveEquivalences(o);
  return LIST_IDS.map((id): ListRow => {
    const d = deltas[id];
    const mark = {
      ...(d.replace !== undefined ? { fullList: true as const } : {}),
      ...(d.byHand ? { byHand: true as const } : {}),
    };
    if (id === "joiners")
      return {
        id,
        label: LIST_TEXT.joiners.label,
        value: list(p.segmentation.joiners),
        origin: origin(v.segmentation, "joiners"),
        ...mark,
      };
    if (id === "contactLanguages")
      return {
        id,
        label: LIST_TEXT.contactLanguages.label,
        value: list(p.contactLanguages.ordered),
        origin: origin(v.contactLanguages, "ordered"),
        ...mark,
      };
    return {
      id,
      label: LIST_TEXT.equivalences.label,
      value: `${eq.length} rule${eq.length === 1 ? "" : "s"}`,
      origin: origin(v.normalization, "equivalences"),
      ...mark,
    };
  });
}

const deltaText = (add: readonly string[], remove: readonly string[]): string =>
  [
    add.length > 0 ? `adds ${add.join(" ")}` : "",
    remove.length > 0 ? `removes ${remove.join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ") || "not set in this file";

/** The list rows for a language PanGloss does not hold: only what the file does to each list. */
export function fileListRows(deltas: ListDeltas): ListRow[] {
  return LIST_IDS.map((id): ListRow => {
    const d = deltas[id];
    let value: string;
    if (d.replace !== undefined) {
      value =
        id === "equivalences"
          ? `${d.replace.length} rule${d.replace.length === 1 ? "" : "s"}`
          : list(d.replace as string[]);
    } else {
      value =
        id === "equivalences"
          ? deltaText(
              deltas.equivalences.add.map((r) => r.id),
              deltas.equivalences.remove,
            )
          : deltaText(d.add as string[], d.remove);
    }
    return {
      id,
      label: LIST_TEXT[id].label,
      value,
      ...(d.replace !== undefined ? { fullList: true as const } : {}),
      ...(d.byHand ? { byHand: true as const } : {}),
    };
  });
}

/** What a list row says under its name. */
export function listRowDescription(r: ListRow): string {
  if (r.byHand) return `${r.value} · written by hand in the file: change it there`;
  if (r.fullList)
    return r.origin
      ? `${r.value} · full list · from ${ORIGIN_TEXT[r.origin]}`
      : `${r.value} · full list in this file`;
  return r.origin ? `${r.value} · from ${ORIGIN_TEXT[r.origin]}` : r.value;
}

/** Swaps the item at `index` with its neighbour at `index + delta`; returns undefined at boundaries. */
export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] | undefined {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return undefined;
  const next = [...items];
  const a = next[index] as T;
  const b = next[target] as T;
  next[index] = b;
  next[target] = a;
  return next;
}

/** An item button inside a list menu (Move up / Move down on mixed-in languages, Edit on equivalences). */
export interface ListMenuButton {
  icon: "arrow-up" | "arrow-down" | "edit";
  tooltip: string;
  action: "edit" | "editRule";
  edit?: ListEdit;
  rule?: Equivalence;
}

/** One row of a list's menu; `edit` is what picking it does (absent: it opens a prompt or goes back). */
export interface ListMenuItem {
  label: string;
  description?: string;
  detail?: string;
  /** `add` and `drop` open the prompt for a value to put in or take out; `back` returns to the list of settings; `info` does nothing. */
  action: "add" | "drop" | "back" | "edit" | "info";
  edit?: ListEdit;
  buttons?: ListMenuButton[];
}

/** Placeholder line at the top of a list's menu, noting full-list / replace semantics where relevant. */
export function listPlaceholder(
  id: ListId,
  tag: string,
  delta: ListDelta | ListDeltas["equivalences"],
  effective: readonly string[] | undefined,
): string {
  const label = LIST_TEXT[id].label;
  if (id === "contactLanguages") {
    const ordered = effective ?? (delta as ListDelta).replace;
    const canReorder = ordered !== undefined && ordered.length > 1;
    if (delta.replace !== undefined)
      return `${label} for ${tag}: full list (replaces the pack's list); pick to remove${canReorder ? ", or use arrows to reorder" : ""}`;
    if (canReorder)
      return `${label} for ${tag}: pick to remove, or use arrows to reorder (replaces the pack's list)`;
    return `${label} for ${tag}: pick a value to take it out, or add one`;
  }
  if (id === "equivalences") {
    if (delta.replace !== undefined)
      return `${label} for ${tag}: full list (replaces the pack's list); pick to remove, or edit to change`;
    return `${label} for ${tag}: pick to remove, edit to change, or add one`;
  }
  if (delta.replace !== undefined)
    return `${label} for ${tag}: full list (replaces the pack's list); pick a value to take it out, or add one`;
  return `${label} for ${tag}: pick a value to take it out, or add one`;
}

/**
 * The menu for one list. With `effective` (the language PanGloss holds) every value now in the list is a row, picking
 * one takes it out. Without it (another language) the file's own full list (if written as one) or additions and
 * removals are the rows, and a removal of a value from the earlier list is typed in. Picking what this file changed
 * undoes that change.
 */
export function listMenu(
  id: ListId,
  delta: ListDelta | ListDeltas["equivalences"],
  effective: readonly string[] | undefined,
  rules?: readonly Equivalence[],
): ListMenuItem[] {
  const text = LIST_TEXT[id];
  const items: ListMenuItem[] = [
    { label: "$(arrow-left) Back to the text policy", action: "back" },
    { label: `$(add) ${text.addLabel}…`, action: "add" },
  ];
  const take = (value: string): ListEdit =>
    id === "equivalences"
      ? { list: "equivalences", op: "remove", id: value }
      : { list: id, op: "remove", value };
  if (id === "equivalences") {
    const d = delta as ListDeltas["equivalences"];
    const shown = effective ? (rules ?? []) : (d.replace ?? d.add);
    for (const r of shown)
      items.push({
        label: `$(close) ${equivalenceText(r)}`,
        description:
          d.replace !== undefined
            ? "in this file · pick to remove, or edit to change"
            : d.add.some((a) => a.id === r.id)
              ? "added in this file · pick to take it out, or edit to change"
              : "from before · pick to remove it, or edit to change",
        action: "edit",
        edit: take(r.id),
        buttons: [
          {
            icon: "edit",
            tooltip: "Edit equivalent spelling",
            action: "editRule",
            rule: r,
          },
        ],
      });
    for (const id2 of d.remove)
      items.push({
        label: `$(circle-slash) ${id2}`,
        description: "removed in this file · edit the file to put it back",
        action: "info",
      });
  } else {
    const d = delta as ListDelta;
    const shown = effective ?? d.replace ?? d.add;
    const canReorder =
      id === "contactLanguages" &&
      (effective !== undefined || d.replace !== undefined) &&
      shown.length > 1;
    const replaceNote = d.replace !== undefined ? "" : " (replaces the pack's list)";
    for (let i = 0; i < shown.length; i++) {
      const v = shown[i] as string;
      const buttons: ListMenuButton[] = [];
      if (canReorder) {
        const up = moveItem(shown, i, -1);
        if (up)
          buttons.push({
            icon: "arrow-up",
            tooltip: `Move up${replaceNote}`,
            action: "edit",
            edit: { list: "contactLanguages", op: "replace", values: up },
          });
        const down = moveItem(shown, i, 1);
        if (down)
          buttons.push({
            icon: "arrow-down",
            tooltip: `Move down${replaceNote}`,
            action: "edit",
            edit: { list: "contactLanguages", op: "replace", values: down },
          });
      }
      items.push({
        label: `$(close) ${v}`,
        description:
          d.replace !== undefined
            ? "in this file · pick to remove"
            : d.add.includes(v)
              ? "added in this file · pick to take it out"
              : "from before · pick to remove it",
        action: "edit",
        edit: take(v),
        ...(buttons.length > 0 ? { buttons } : {}),
      });
    }
    for (const v of d.remove)
      items.push({
        label: `$(circle-slash) ${v}`,
        description: "removed in this file · pick to put it back",
        action: "edit",
        edit: { list: id, op: "add", value: v },
      });
  }
  if (!effective && delta.replace === undefined)
    items.push({
      label: `$(close) Remove ${id === "equivalences" ? "a rule" : `a ${text.one}`} of the list from before…`,
      description: "the list from before is PanGloss's: type what to remove",
      action: "drop",
    });
  if (d0(delta))
    items.push({
      label: "$(discard) Use the list from before",
      description: "removes this file's changes to the list",
      action: "edit",
      edit: { list: id, op: "reset" },
    });
  return items;
}

const d0 = (d: {
  add: readonly unknown[];
  remove: readonly unknown[];
  replace?: readonly unknown[];
}): boolean => d.add.length > 0 || d.remove.length > 0 || d.replace !== undefined;
