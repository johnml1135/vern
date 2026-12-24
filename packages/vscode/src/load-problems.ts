/** Where load problems go: the output channel gets every line, the user gets one warning. */
export interface ProblemSink {
  log(line: string): void;
  warn(message: string): void;
}

/** Shows the problems of one project load once: each in the log, a single notification for all. */
export function reportLoadProblems(
  name: string,
  problems: readonly string[],
  sink: ProblemSink,
  /** The name on the log lines, which people paste elsewhere. */
  logName = name,
): void {
  if (problems.length === 0) return;
  for (const p of problems) sink.log(`${logName}: ${p}`);
  sink.warn(
    `Vern: ${name} opened with ${problems.length} problem${problems.length === 1 ? "" : "s"} (see the Vern output).`,
  );
}
