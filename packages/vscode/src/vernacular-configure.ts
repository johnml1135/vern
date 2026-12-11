import { isFontName, type Underline, type VernacularAppearance } from "@vern/engine";
import {
  LAYERS,
  MARK_FIELDS,
  type MarkLayer,
  resolveMarks,
  shadowedBy,
  type VernacularMarks,
} from "./vernacular-style.ts";

export interface PickItem<T> {
  label: string;
  description?: string;
  value: T;
}

/** The few QuickPick shapes the flow uses, so the flow runs in a test with no editor. */
export interface ConfigureUi {
  /** One choice; `onActive` runs as the highlight moves (the live preview). Undefined: dismissed. */
  pick<T>(o: {
    title: string;
    items: PickItem<T>[];
    active: T;
    onActive?: (value: T) => void;
  }): Promise<T | undefined>;
  /** Several choices; `onChange` runs as ticks change. Undefined: dismissed. */
  pickMany<T>(o: {
    title: string;
    items: PickItem<T>[];
    selected: readonly T[];
    onChange?: (values: readonly T[]) => void;
  }): Promise<readonly T[] | undefined>;
  input(o: {
    title: string;
    prompt: string;
    value: string;
    validate: (text: string) => string | undefined;
  }): Promise<string | undefined>;
}

export interface ConfigureDeps {
  ui: ConfigureUi;
  /** The marks in force now: the picks start there. */
  current: VernacularMarks;
  /** The layers as stored, to say what still wins over the saved choice. */
  layers: Partial<Record<MarkLayer, VernacularAppearance>>;
  /** Where a save may go (no project folder open: no `project`). */
  targets: readonly MarkLayer[];
  /** Draw `marks` over everything while the flow runs; undefined removes the preview. */
  preview(marks: Partial<VernacularMarks> | undefined): void;
  save(target: MarkLayer, marks: VernacularMarks): Promise<void>;
}

const TARGET_LABEL: Record<MarkLayer, string> = {
  project: "Project: .pangloss/pangloss.config.json, shared with the team",
  workspace: "Workspace: VS Code workspace settings",
  user: "User: VS Code user settings",
};
const TARGET_SHORT: Record<MarkLayer, string> = {
  project: "the project file",
  workspace: "workspace settings",
  user: "user settings",
};

/**
 * Colour, marks, font, then where to keep them, each step previewed live. Saves all five fields (so the stored
 * choice does not move when a default does) and returns the one-line confirmation; undefined when dismissed.
 */
export async function configureVernacular(d: ConfigureDeps): Promise<string | undefined> {
  const chosen: VernacularMarks = { ...d.current };
  const show = (m: Partial<VernacularMarks>) => d.preview({ ...chosen, ...m });
  try {
    const colorChoice = await d.ui.pick<string>({
      title: "Vernacular text: colour (1 of 5)",
      active: chosen.color.startsWith("#") ? "custom" : chosen.color,
      items: [
        { label: "Fern green", description: "readable on light and dark themes", value: "fern" },
        {
          label: "Theme green",
          description: "the green your theme uses for added files",
          value: "theme",
        },
        { label: "Custom colour...", description: "a #rrggbb value", value: "custom" },
        { label: "No colour", description: "use the marks below only", value: "none" },
      ],
      onActive: (v) => {
        if (v !== "custom") show({ color: v });
      },
    });
    if (colorChoice === undefined) return undefined;
    if (colorChoice === "custom") {
      const hex = await d.ui.input({
        title: "Vernacular text: custom colour",
        prompt: "A colour as #rrggbb, for example #4f7942",
        value: chosen.color.startsWith("#") ? chosen.color : "#4f7942",
        validate: (t) => (/^#[0-9a-fA-F]{6}$/.test(t.trim()) ? undefined : "Use #rrggbb"),
      });
      if (hex === undefined) return undefined;
      chosen.color = hex.trim().toLowerCase();
    } else chosen.color = colorChoice;
    show({});

    const flags = await d.ui.pickMany<"bold" | "italic">({
      title: "Vernacular text: bold, italic (2 of 5)",
      selected: [
        ...(chosen.bold ? (["bold"] as const) : []),
        ...(chosen.italic ? (["italic"] as const) : []),
      ],
      items: [
        { label: "Bold", value: "bold" },
        { label: "Italic", value: "italic" },
      ],
      onChange: (v) => show({ bold: v.includes("bold"), italic: v.includes("italic") }),
    });
    if (flags === undefined) return undefined;
    chosen.bold = flags.includes("bold");
    chosen.italic = flags.includes("italic");

    const underline = await d.ui.pick<Underline>({
      title: "Vernacular text: underline (3 of 5)",
      active: chosen.underline,
      items: [
        { label: "No underline", value: "none" },
        { label: "Dotted underline", value: "dotted" },
        { label: "Solid underline", value: "solid" },
      ],
      onActive: (v) => show({ underline: v }),
    });
    if (underline === undefined) return undefined;
    chosen.underline = underline;
    show({});

    const fontChoice = await d.ui.pick<string>({
      title: "Vernacular text: font (4 of 5)",
      active: chosen.font === "" || chosen.font === "off" ? chosen.font : "name",
      items: [
        {
          label: "The writing system's font",
          description: "from the project or the file's front matter; a missing font falls back",
          value: "",
        },
        { label: "A font by name...", value: "name" },
        { label: "No font change", description: "the editor font", value: "off" },
      ],
      onActive: (v) => {
        if (v !== "name") show({ font: v });
      },
    });
    if (fontChoice === undefined) return undefined;
    if (fontChoice === "name") {
      const name = await d.ui.input({
        title: "Vernacular text: font",
        prompt: "A font family installed on this machine, such as Noto Sans Tamil",
        value: chosen.font !== "" && chosen.font !== "off" ? chosen.font : "",
        validate: (t) =>
          t.trim() !== "" && isFontName(t.trim()) ? undefined : "Use a plain font name",
      });
      if (name === undefined) return undefined;
      chosen.font = name.trim();
    } else chosen.font = fontChoice;
    show({});

    const target = await d.ui.pick<MarkLayer>({
      title: "Vernacular text: save to (5 of 5)",
      active: d.targets[0] ?? "user",
      items: LAYERS.filter((l) => d.targets.includes(l)).map((l) => ({
        label: TARGET_LABEL[l],
        value: l,
      })),
    });
    if (target === undefined) return undefined;
    await d.save(target, chosen);
    const over = shadowedBy(target, MARK_FIELDS, d.layers);
    const note = over.length
      ? `; some of these are still overridden by ${over.map((l) => TARGET_SHORT[l]).join(" and ")}`
      : "";
    return `Vernacular style saved to ${TARGET_SHORT[target]}${note}.`;
  } finally {
    d.preview(undefined);
  }
}

/** The marks a stored layer plus the others give, as the picks start from them. */
export const currentMarks = (layers: Partial<Record<MarkLayer, VernacularAppearance>>) =>
  resolveMarks(LAYERS.map((l) => layers[l] ?? {}));
