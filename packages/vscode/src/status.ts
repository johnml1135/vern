import type { EngineState } from "@vern/engine";

export interface StatusView {
  text: string;
  tooltip: string;
}

const baseName = (path: string) =>
  path
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/\.fwdata$/, "") ?? path;

/** What the status bar shows for the engine; `project` is the picked project, if any. */
export function statusView(state: EngineState, project: string | undefined): StatusView {
  switch (state.kind) {
    case "idle":
      return project
        ? {
            text: `$(book) Vern: ${baseName(project)}`,
            tooltip: "Engine starts on first use. Click to pick another project.",
          }
        : { text: "$(book) Vern: no project", tooltip: "Click to pick a FieldWorks project." };
    case "loading":
      return {
        text: `$(sync~spin) Vern: loading ${baseName(state.project)}`,
        tooltip: "PanGloss is loading the project.",
      };
    case "ready":
      return {
        text: `$(check) Vern: ready (${state.loadMs} ms)`,
        tooltip: `${baseName(state.project)} loaded in ${state.loadMs} ms.`,
      };
    case "error":
      return {
        text: "$(error) Vern: error",
        tooltip: `${state.error.code}: ${state.error.message}`,
      };
  }
}
