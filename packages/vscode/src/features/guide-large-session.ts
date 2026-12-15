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
 * and the last finished read per document. Under typing that never pauses a forced read is older than the document when
 * it arrives: the outline takes it, while diagnostics, Problems and block lines keep their version checks, because a
 * result painted at old offsets would put findings on the wrong text (#433).
 */
export class LargeGuideSession {
  readonly #reader: Pick<LargeGuideReader, "analyse" | "forget">;
  readonly #project: () => Project;
  readonly #runs = new VersionCache<Promise<LargeResult | undefined>>();
  readonly #done = new Map<string, LargeResult>();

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
      return this.#reader.analyse(key, version, text, this.#project()).then((analysis) => {
        if (!analysis) return undefined;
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

  /** The project changed: the reads were made under another project's writing systems. */
  clear(): void {
    this.#runs.clear();
  }

  /** The document closed: nothing of it is kept, and a read still running writes nothing. */
  forget(key: string): void {
    this.#runs.forget(key);
    this.#done.delete(key);
    this.#reader.forget(key);
  }
}
