import { OfficeRefused, type SourceRead } from "@vern/extract";
import { yieldToLoop } from "../internal/util.ts";
import type { SourceFile } from "../words/index.ts";

/** A file the host could read: its size is known before it is read. */
export interface FileCandidate {
  path: string;
  /** Bytes on disk, or of the open buffer. */
  size: number;
  /** The editor's language id for an open buffer. */
  languageId?: string;
  /** The text, or a draft's text with the languages it declares (#407). */
  read(): string | SourceRead | Promise<string | SourceRead>;
}

export interface FileLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

/** What the limits left out, so the results can say so. */
export interface FileOmissions {
  /** Files past the count limit. */
  files: number;
  /** Files over the per-file size. */
  oversize: number;
  /** Files that would take the total past its limit. */
  overTotal: number;
}

export const DEFAULT_FILE_LIMITS = {
  maxFiles: 50_000,
  maxFileBytes: 10_000_000,
  maxTotalBytes: 100_000_000,
} as const;

export const noOmissions = (): FileOmissions => ({
  files: 0,
  oversize: 0,
  overTotal: 0,
});

/**
 * True when the limits cut what a full read would keep, so a patch cannot know what
 * the files it did not read would add. An oversize file alone does not count: it stays out of a patch as well.
 */
export function scanIsLimited(o: FileOmissions): boolean {
  return o.files > 0 || o.overTotal > 0;
}

/** Would a scan patched to this many files and bytes pass a limit that a full read applies by leaving files out. */
export function patchExceedsLimits(files: number, bytes: number, limits: FileLimits = {}): boolean {
  const { maxFiles, maxTotalBytes } = { ...DEFAULT_FILE_LIMITS, ...limits };
  return files > maxFiles || bytes > maxTotalBytes;
}

/** A new folder with entries holds files the scan cannot know: read everything. An empty one holds none. */
export function folderNeedsRescan(isDirectory: boolean, entries: number): boolean {
  return isDirectory && entries > 0;
}

/**
 * Reads candidates in order within the limits, never reading what it leaves out, and counts each
 * kind of omission. A file that cannot be read is skipped (it went away between listing and reading).
 * Checks the signal and yields between files; an abort returns what was read so far.
 */
export async function collectFiles(
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  limits: FileLimits = {},
  opts: { signal?: AbortSignal; sliceMs?: number } = {},
): Promise<{ files: SourceFile[]; omitted: FileOmissions }> {
  const { maxFiles, maxFileBytes, maxTotalBytes } = { ...DEFAULT_FILE_LIMITS, ...limits };
  const slice = opts.sliceMs ?? 15;
  const files: SourceFile[] = [];
  const omitted = noOmissions();
  let total = 0;
  let sliceStart = Date.now();
  for await (const c of candidates) {
    if (opts.signal?.aborted) break;
    if (Date.now() - sliceStart >= slice) {
      await yieldToLoop();
      sliceStart = Date.now();
    }
    if (files.length >= maxFiles) omitted.files++;
    else if (c.size > maxFileBytes) omitted.oversize++;
    else if (total + c.size > maxTotalBytes) omitted.overTotal++;
    else {
      try {
        const got = await c.read();
        const read = typeof got === "string" ? { text: got } : got;
        files.push({
          path: c.path,
          text: read.text,
          ...(read.languageRuns ? { languageRuns: read.languageRuns } : {}),
          ...(c.languageId ? { languageId: c.languageId } : {}),
        });
        total += c.size;
      } catch (e) {
        // A draft Vern refuses is named in the results (a read error), never dropped; anything else was gone or
        // unreadable between the listing and the read: not a search failure.
        if (e instanceof OfficeRefused) files.push({ path: c.path, text: "", refused: e.message });
      }
    }
  }
  return { files, omitted };
}
