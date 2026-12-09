import type { EngineState } from "@vern/engine";

export interface StatusView {
  text: string;
  tooltip: string;
}

/** One loaded project and the state of its serve. */
export interface LoadedState {
  project: string;
  state: EngineState;
}

const baseName = (path: string) =>
  path
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/\.fwdata$/, "") ?? path;

function part(l: LoadedState): { icon: string; label: string; detail: string } {
  switch (l.state.kind) {
    case "loading":
      return { icon: "$(sync~spin)", label: "loading", detail: "loading" };
    case "ready":
      return {
        icon: "$(check)",
        label: `ready (${l.state.loadMs} ms)`,
        detail: `loaded in ${l.state.loadMs} ms`,
      };
    case "error":
      return {
        icon: "$(error)",
        label: "error",
        detail: `${l.state.error.code}: ${l.state.error.message}`,
      };
    case "idle":
      return { icon: "$(book)", label: "idle", detail: "stopped" };
  }
}

/**
 * What the status bar shows: every loaded project with its own state, or the picked project while
 * nothing is loaded. `project` is the picked project, if any.
 */
export function statusView(
  loaded: readonly LoadedState[],
  project: string | undefined,
  notices: readonly { project: string; message: string }[] = [],
): StatusView {
  const base = statusBase(loaded, project);
  if (notices.length === 0) return base;
  return {
    text: `${base.text} $(warning)`,
    tooltip: [
      ...notices.map((n) => `${baseName(n.project)}: PanGloss refused the roots: ${n.message}`),
      base.tooltip,
    ].join("\n"),
  };
}

function statusBase(loaded: readonly LoadedState[], project: string | undefined): StatusView {
  if (loaded.length === 0) {
    return project
      ? {
          text: `$(book) Vern: ${baseName(project)}`,
          tooltip: "Engine starts on first use. Click to pick another project.",
        }
      : { text: "$(book) Vern: no project", tooltip: "Click to pick a FieldWorks project." };
  }
  const parts = loaded.map((l) => ({ l, ...part(l) }));
  const text = parts
    .map((p, i) => `${p.icon} ${i === 0 ? "Vern: " : ""}${baseName(p.l.project)} ${p.label}`)
    .join(", ");
  const tooltip = [
    ...parts.map((p) => `${baseName(p.l.project)}: ${p.detail}`),
    "Click to pick another project.",
  ].join("\n");
  return { text, tooltip };
}
