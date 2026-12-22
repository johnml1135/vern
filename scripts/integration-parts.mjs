/**
 * CI runs the integration suite as two parts side by side (#581), by test file: the names are the labels of
 * packages/vscode/.vscode-test.integration.mjs. Every label is in one part.
 */
export const PARTS = { main: ["main"], windows: ["upgrade", "fwmd"] };
