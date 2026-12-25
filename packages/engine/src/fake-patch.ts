import { parse as parseToml } from "smol-toml";
import { policyKey, TEXT_POLICY_FORMAT, TextPolicyError } from "./spell/text-policy.ts";
import {
  compareCodePoints,
  formatWordListsToml,
  normalizeWordLists,
  parseWordListsToml,
  tomlErrorLoc,
  WORD_LISTS_FORMAT,
  type WordLists,
  WordListsError,
} from "./spell/wordlists.ts";
import {
  NON_WORD_RULE_KEYS,
  type NonWordRuleKey,
  type TextPolicyEdit,
  type WordListEdit,
} from "./types.ts";

const WHITE_SPACE = /\p{White_Space}/u;

const detectFormat = (text: string) => ({
  bom: text.startsWith("\uFEFF") ? "\uFEFF" : "",
  eol: text.includes("\r\n") ? "\r\n" : "\n",
});

/** Replaces or inserts a TOML multi-line array for `key` while preserving comments, BOM, and line endings. */
function patchTomlArray(
  source: string,
  key: string,
  words: readonly string[],
  eol: string,
): string {
  const lines = source.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const formatted =
    words.length === 0
      ? [`${key} = []`]
      : [`${key} = [`, ...words.map((w) => `  ${JSON.stringify(w)},`), "]"];
  const startRe = new RegExp(`^\\s*${key}\\s*=\\s*\\[`);
  const start = lines.findIndex((l) => startRe.test(l));
  if (start >= 0) {
    // Keep comment lines inside the existing array block when present.
    let end = start;
    const keptComments: string[] = [];
    while (end < lines.length && !lines[end]?.includes("]")) {
      if (end > start && lines[end]?.trim().startsWith("#")) {
        keptComments.push(lines[end] as string);
      }
      end++;
    }
    const replacement =
      words.length === 0 && keptComments.length === 0
        ? [`${key} = []`]
        : [`${key} = [`, ...keptComments, ...words.map((w) => `  ${JSON.stringify(w)},`), "]"];
    lines.splice(start, end - start + 1, ...replacement);
  } else {
    lines.push(...formatted);
  }
  return `${lines.join(eol)}${eol}`;
}

export interface FakeWordListsPatchResult {
  lists: WordLists;
  canonical: string;
  patchedDocument: string;
  documentChanged: boolean;
}

/** Lossless TOML patch helper for `FakeEngine` mirroring PanGloss `#1746` `wordLists` `mode: "patch"`. */
export function fakePatchWordLists(
  inputText: string | undefined,
  languageArg: string | undefined,
  edits: readonly WordListEdit[],
): FakeWordListsPatchResult {
  const hasDoc = inputText !== undefined && inputText.trim() !== "";
  let base: WordLists;
  let bom = "";
  let eol = "\n";
  let source = "";
  if (hasDoc) {
    const raw = inputText as string;
    ({ bom, eol } = detectFormat(raw));
    source = raw.replace(/^\uFEFF/, "");
    base = parseWordListsToml(raw);
    if (languageArg !== undefined && base.language !== languageArg) {
      throw new WordListsError(
        `word lists: language ${JSON.stringify(languageArg)} does not match document language ${JSON.stringify(base.language)}`,
      );
    }
  } else {
    if (!languageArg || languageArg.trim() === "") {
      throw new WordListsError('word lists patch: "language" is required when document is blank');
    }
    base = { language: languageArg, accepted: [], ignored: [] };
    source = `format = "${WORD_LISTS_FORMAT}"\nlanguage = ${JSON.stringify(languageArg)}\naccepted = []\nignored = []\n`;
  }

  const accepted = new Set(base.accepted.map((w) => w.normalize("NFD")));
  const ignored = new Set(base.ignored.map((w) => w.normalize("NFD")));
  for (const edit of edits) {
    const target = edit.list === "accepted" ? accepted : ignored;
    const other = edit.list === "accepted" ? ignored : accepted;
    for (const raw of edit.words) {
      if (raw === "" || WHITE_SPACE.test(raw)) {
        throw new WordListsError(
          `word lists for ${JSON.stringify(base.language)}: ${JSON.stringify(raw)} in ${JSON.stringify(edit.list)} is not a single word`,
        );
      }
      const w = raw.normalize("NFD");
      if (edit.op === "remove") {
        target.delete(w);
      } else if (other.has(w)) {
        const conflict = edit.onConflict ?? "move";
        if (conflict === "move") {
          other.delete(w);
          target.add(w);
        }
      } else {
        target.add(w);
      }
    }
  }

  const next = normalizeWordLists(
    base.language,
    [...accepted].sort(compareCodePoints),
    [...ignored].sort(compareCodePoints),
  );
  const canonical = formatWordListsToml(next.language, next.accepted, next.ignored);
  let patchedBody = source;
  patchedBody = patchTomlArray(patchedBody, "accepted", next.accepted, eol);
  patchedBody = patchTomlArray(patchedBody, "ignored", next.ignored, eol);
  const patchedDocument = `${bom}${patchedBody}`;
  const documentChanged = !hasDoc || patchedDocument !== inputText;
  return { lists: next, canonical, patchedDocument, documentChanged };
}

const isBarePolicy = (body: string): boolean => {
  const lines = body.split(/\r?\n/);
  return lines.every(
    (l) =>
      l.trim() === "" ||
      /^\s*(format|language)\s*=/.test(l) ||
      /^\s*\[\s*(non_word_rules|segmentation|contact_languages|normalization)\s*\]\s*$/.test(l),
  );
};

function setSectionKey(
  source: string,
  section: string,
  key: string,
  tomlValue: string | undefined,
  eol: string,
): string {
  const lines = source.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const headerRe = new RegExp(`^\\s*\\[\\s*${section}\\s*\\]\\s*(#.*)?$`);
  const anyHeader = /^\s*\[/;
  const keyRe = new RegExp(`^\\s*${key}\\s*=`);
  const secStart = lines.findIndex((l) => headerRe.test(l));
  if (secStart < 0) {
    if (tomlValue === undefined) return `${lines.join(eol)}${eol}`;
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
    lines.push(`[${section}]`, `${key} = ${tomlValue}`);
    return `${lines.join(eol)}${eol}`;
  }
  let secEnd = lines.length;
  for (let i = secStart + 1; i < lines.length; i++) {
    if (anyHeader.test(lines[i] as string)) {
      secEnd = i;
      break;
    }
  }
  const keyAt = lines.findIndex((l, i) => i > secStart && i < secEnd && keyRe.test(l));
  if (tomlValue === undefined) {
    if (keyAt >= 0) lines.splice(keyAt, 1);
  } else if (keyAt >= 0) {
    lines[keyAt] = `${key} = ${tomlValue}`;
  } else {
    lines.splice(secEnd, 0, `${key} = ${tomlValue}`);
  }
  return `${lines.join(eol)}${eol}`;
}

export interface FakeTextPolicyPatchResult {
  documentChanged: boolean;
  removed: boolean;
  patchedDocument?: string;
}

const listLocation = (
  list: "joiners" | "strippableEdgeChars" | "contactLanguages",
): { section: string; key: string } => {
  if (list === "joiners") return { section: "segmentation", key: "joiners" };
  if (list === "strippableEdgeChars")
    return { section: "segmentation", key: "strippable_edge_chars" };
  return { section: "contact_languages", key: "ordered" };
};

/** Lossless TOML patch helper for `FakeEngine` mirroring PanGloss `#1746` `textPolicy` `mode: "patch"`. */
export function fakePatchTextPolicy(
  inputText: string | undefined,
  languageArg: string | undefined,
  edits: readonly TextPolicyEdit[],
): FakeTextPolicyPatchResult {
  const hasDoc = inputText !== undefined && inputText.trim() !== "";
  let bom = "";
  let eol = "\n";
  let source = "";
  let doc: Record<string, unknown>;
  if (hasDoc) {
    const raw = inputText as string;
    ({ bom, eol } = detectFormat(raw));
    source = raw.replace(/^\uFEFF/, "");
    try {
      doc = parseToml(source);
    } catch (e) {
      throw new TextPolicyError(
        `the text policy is not valid TOML (${(e as Error).message})`,
        tomlErrorLoc(source, e),
      );
    }
    if (doc.format !== TEXT_POLICY_FORMAT) {
      throw new TextPolicyError(`the text policy must say format = "${TEXT_POLICY_FORMAT}"`);
    }
    if (
      languageArg !== undefined &&
      typeof doc.language === "string" &&
      doc.language !== languageArg
    ) {
      throw new TextPolicyError(
        `the text policy language ${JSON.stringify(languageArg)} does not match document language ${JSON.stringify(doc.language)}`,
      );
    }
  } else {
    if (!languageArg || languageArg.trim() === "") {
      throw new TextPolicyError('text policy patch: "language" is required when document is blank');
    }
    source = `format = "${TEXT_POLICY_FORMAT}"\nlanguage = ${JSON.stringify(languageArg)}\n`;
    doc = { format: TEXT_POLICY_FORMAT, language: languageArg };
  }

  let body = source;
  const readDelta = (section: string, opKey: string): string[] => {
    const sec = doc[section] as Record<string, unknown> | undefined;
    const val = sec?.[opKey];
    return Array.isArray(val) ? val.filter((x): x is string => typeof x === "string") : [];
  };
  const writeDelta = (section: string, opKey: string, values: string[] | undefined) => {
    const sec = (doc[section] ?? {}) as Record<string, unknown>;
    if (values === undefined) delete sec[opKey];
    else sec[opKey] = values;
    doc[section] = sec;
    body = setSectionKey(body, section, opKey, values ? JSON.stringify(values) : undefined, eol);
  };
  const deltaSection = (list: "joiners" | "strippableEdgeChars" | "contactLanguages"): string => {
    const { section, key } = listLocation(list);
    return `${section}.${key}`;
  };

  for (const edit of edits) {
    switch (edit.op) {
      case "setNonWordRule": {
        if (!NON_WORD_RULE_KEYS.includes(edit.key as NonWordRuleKey)) {
          throw new TextPolicyError(`unknown non-word rule ${edit.key}`);
        }
        const k = policyKey(edit.key);
        const val =
          edit.value === null || edit.value === undefined ? undefined : String(edit.value);
        body = setSectionKey(body, "non_word_rules", k, val, eol);
        break;
      }
      case "setAllCapsMinLen": {
        const val =
          edit.value === null || edit.value === undefined ? undefined : String(edit.value);
        body = setSectionKey(body, "non_word_rules", "all_caps_min_len", val, eol);
        break;
      }
      case "listAdd": {
        const section = deltaSection(edit.list);
        const cur = readDelta(section, "add");
        if (!cur.includes(edit.value)) cur.push(edit.value);
        writeDelta(section, "add", cur);
        break;
      }
      case "listRemove": {
        const section = deltaSection(edit.list);
        const cur = readDelta(section, "remove");
        if (!cur.includes(edit.value)) cur.push(edit.value);
        writeDelta(section, "remove", cur);
        break;
      }
      case "listReplace": {
        const section = deltaSection(edit.list);
        writeDelta(section, "add", undefined);
        writeDelta(section, "remove", undefined);
        writeDelta(section, "replace", edit.values);
        break;
      }
      case "listReset": {
        const section = deltaSection(edit.list);
        writeDelta(section, "add", undefined);
        writeDelta(section, "remove", undefined);
        writeDelta(section, "replace", undefined);
        break;
      }
      case "equivalenceAdd":
      case "equivalenceUpdate":
      case "equivalenceRemove":
      case "equivalenceReset": {
        const section = "normalization.equivalences";
        const eqTable = (doc[section] ?? {}) as Record<string, unknown>;
        const norm = (doc.normalization ?? {}) as Record<string, unknown>;
        const baseEqs = Array.isArray(norm.equivalences)
          ? [...(norm.equivalences as Array<Record<string, unknown>>)]
          : undefined;
        const formatRules = (arr: Array<Record<string, unknown>>) =>
          `[${arr
            .map((r) => {
              const fields = [
                `id = ${JSON.stringify(r.id)}`,
                `from = ${JSON.stringify(r.from)}`,
                `to = ${JSON.stringify(r.to)}`,
                ...(typeof r.note === "string" ? [`note = ${JSON.stringify(r.note)}`] : []),
              ];
              return `{ ${fields.join(", ")} }`;
            })
            .join(", ")}]`;
        if (edit.op === "equivalenceReset") {
          delete eqTable.add;
          delete eqTable.remove;
          delete norm.equivalences;
          body = setSectionKey(body, section, "add", undefined, eol);
          body = setSectionKey(body, section, "remove", undefined, eol);
          body = setSectionKey(body, "normalization", "equivalences", undefined, eol);
        } else if (edit.op === "equivalenceRemove") {
          const rem = Array.isArray(eqTable.remove) ? [...(eqTable.remove as string[])] : [];
          if (!rem.includes(edit.id)) rem.push(edit.id);
          eqTable.remove = rem;
          body = setSectionKey(body, section, "remove", JSON.stringify(rem), eol);
        } else if (edit.op === "equivalenceUpdate" && baseEqs) {
          const idx = baseEqs.findIndex((r) => r.id === edit.rule.id);
          if (idx >= 0) baseEqs[idx] = { ...edit.rule };
          else baseEqs.push({ ...edit.rule });
          norm.equivalences = baseEqs;
          body = setSectionKey(body, "normalization", "equivalences", formatRules(baseEqs), eol);
        } else {
          const added = Array.isArray(eqTable.add)
            ? [...(eqTable.add as Array<Record<string, unknown>>)]
            : [];
          const idx = added.findIndex((r) => r.id === edit.rule.id);
          if (idx >= 0) added[idx] = { ...edit.rule };
          else added.push({ ...edit.rule });
          eqTable.add = added;
          body = setSectionKey(body, section, "add", formatRules(added), eol);
        }
        doc[section] = eqTable;
        doc.normalization = norm;
        break;
      }
    }
  }

  if (isBarePolicy(body)) {
    return { documentChanged: hasDoc, removed: true };
  }
  const patchedDocument = `${bom}${body}`;
  return {
    documentChanged: !hasDoc || patchedDocument !== inputText,
    removed: false,
    patchedDocument,
  };
}
