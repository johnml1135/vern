import type { GuideRead, Project } from "@vern/fwmd";
import { fromPlainRead, type LargeGuideAnalysis } from "./guide-large.ts";
import type { LargeGuideReader } from "./guide-large-client.ts";
import { VersionCache } from "./guide-version-cache.ts";

/** The part of a document the session reads. */
export interface LargeDoc {
  readonly uri: { toString(): string };
  readonly version: number;
  readonly isClosed: boolean;
  getText(): string;
}

/** A large Guide's read, with the document version it was made for (a forced read can be older than the document). */
export interface LargeResult {
  read: GuideRead;
  analysis: LargeGuideAnalysis;
  version: number;
}

/**
 * The worker reads of the large Guides the host has open: one read per document version shared by every feature,
 * the last finished read per document, and the rule that a read is published against the version it was made for.
 * Under typing that never pauses a read is older than the document when it arrives; its findings and lines are
 * published as they are (a few seconds behind, as any language server's are), and a newer read replaces it (#433).
 */
export class LargeGuideSession {
  readonly #reader: Pick<LargeGuideReader, "analyse" | "forget">;
  readonly #project: () => Project;
  readonly #runs = new VersionCache<Promise<LargeResult | undefined>>();
  readonly #done = new Map<string, LargeResult>();
  /** Bumped when a document is forgotten, so a read that finishes afterwards writes nothing. */
  readonly #generation = new Map<string, number>();

  constructor(reader: Pick<LargeGuideReader, "analyse" | "forget">, project: () => Project) {
    this.#reader = reader;
    this.#project = project;
  }

  /** The read of this document version (undefined: replaced by a newer edit, cancelled, or the document was forgotten). */
  of(doc: LargeDoc): Promise<LargeResult | undefined> {
    const key = doc.uri.toString();
    const version = doc.version;
    return this.#runs.get(key, version, () => {
      const text = doc.getText();
      const generation = this.#generation.get(key) ?? 0;
      return this.#reader.analyse(key, version, text, this.#project()).then((analysis) => {
        if (!analysis || (this.#generation.get(key) ?? 0) !== generation) return undefined;
        const result = { read: fromPlainRead(analysis.read, text), analysis, version };
        this.#done.set(key, result);
        return result;
      });
    });
  }

  /** The last finished read of the document, whatever version it was made for. */
  done(key: string): LargeResult | undefined {
    return this.#done.get(key);
  }

  /** Reads, then hands the result to `apply` unless the document closed meanwhile; true when it was applied. */
  async publish(doc: LargeDoc, apply: (result: LargeResult) => void): Promise<boolean> {
    const version = doc.version;
    const result = await this.of(doc);
    if (!result || doc.isClosed || doc.version !== version) return false;
    apply(result);
    return true;
  }

  /** The project changed: the reads were made under another project's writing systems. */
  clear(): void {
    this.#runs.clear();
  }

  /** The document closed: nothing of it is kept, and a read still running writes nothing. */
  forget(key: string): void {
    this.#generation.set(key, (this.#generation.get(key) ?? 0) + 1);
    this.#runs.forget(key);
    this.#done.delete(key);
    this.#reader.forget(key);
  }
}
