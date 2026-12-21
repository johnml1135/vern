import {
  NON_WORD_RULE_KEYS,
  type NonWordRuleKey,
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

const list = (v: readonly string[] | undefined): string =>
  v && v.length > 0 ? v.join(" ") : "none";

/** The parts of the policy Vern shows but does not edit: change them in the file. */
export function infoRows(o: TextPolicyOutcome): InfoRow[] {
  const { policy: p, provenance: v } = o;
  const n = p.normalization as {
    unicode?: unknown;
    casePolicy?: unknown;
    equivalences?: unknown[];
  };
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
    {
      label: "Equivalent spellings",
      value: `${n.equivalences?.length ?? 0} rule${n.equivalences?.length === 1 ? "" : "s"}`,
      origin: o2(v.normalization, "equivalences"),
    },
    {
      label: "Word-joining characters",
      value: list(p.segmentation.joiners),
      origin: o2(v.segmentation, "joiners"),
    },
    {
      label: "Other languages mixed in",
      value: list(p.contactLanguages.ordered),
      origin: o2(v.contactLanguages, "ordered"),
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
