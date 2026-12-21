// The part of FieldWorks Markdown's (johnml1135.fwmd) FwmdApi v1 that vern uses, copied because its types are not on
// npm. Source: johnml1135/Fieldworks-Markdown, packages/vscode/src/api.ts and ws-registry.ts, at v0.2.0.

export interface WritingSystemOverride {
  font?: string;
  direction?: "ltr" | "rtl";
}

/** Keyed by BCP 47 tag, which FWMD matches case-insensitively. */
export type WritingSystemMap = Record<string, WritingSystemOverride>;

export interface WritingSystemProvider {
  getWritingSystems(documentUri?: string): WritingSystemMap | undefined;
  onDidChange?(listener: () => void): { dispose(): void };
}

export interface FwmdApi {
  readonly apiVersion: 1;
  registerWritingSystems(provider: WritingSystemProvider): { dispose(): void };
}
