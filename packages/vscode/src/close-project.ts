/**
 * "Close project" (#494): the one order in which a chosen project is let go, free of VS Code so a test can show each
 * step runs, runs once, and never overlaps a pick. Stopping what runs only while a project is chosen is
 * `ProjectScoped`'s job (startup.ts); this adds the steps around it.
 */

export interface CloseSteps {
  /** Saves the close first, so a window reload part-way through still starts with no project. */
  remember(): Promise<void>;
  /** The project-scoped set (watchers, poll, status items): `ProjectScoped.update(false)`. */
  stopScoped(): void;
  /** The open project and its index are let go. */
  releaseOpen(): void;
  /** The projects of `vern.grammarProjects` are let go. */
  releaseExtras(): Promise<void>;
  /** Every PanGloss process is stopped, one that is still starting included, and none starts until `resumeEngines`. */
  stopEngines(): Promise<void>;
  /** A project is being chosen: PanGloss may start again. */
  resumeEngines(): void;
  /** Everything derived from the project is forgotten and every view is told (marks, colours, hover, panel, lists). */
  forgetAnswers(): Promise<void> | void;
}

export class ProjectLifecycle {
  #chain: Promise<unknown> = Promise.resolve();
  readonly #steps: CloseSteps;
  readonly #chosen: () => boolean;

  constructor(steps: CloseSteps, chosen: () => boolean) {
    this.#steps = steps;
    this.#chosen = chosen;
  }

  /** Runs `work` after every earlier close or pick has finished, so the two never overlap. */
  serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(work);
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Chooses a project: PanGloss may start before `open` runs (its first request must be answered). If `open` fails and
   * still no project is chosen, PanGloss is stopped again, so a failed pick never leaves it running with no project.
   */
  choose(open: () => Promise<boolean>): Promise<boolean> {
    return this.serial(async () => {
      this.#steps.resumeEngines();
      const ok = await open();
      if (!ok && !this.#chosen()) await this.#steps.stopEngines();
      return ok;
    });
  }

  /**
   * Closes the project. False when none is chosen (a second click, or a close that was already queued). Each step runs even
   * if an earlier one failed, so as much as possible is stopped; the first failure is thrown at the end.
   */
  close(): Promise<boolean> {
    return this.serial(async () => {
      if (!this.#chosen()) return false;
      const s = this.#steps;
      let failure: unknown;
      const step = async (f: () => Promise<void> | void) => {
        try {
          await f();
        } catch (e) {
          failure ??= e;
        }
      };
      await step(() => s.remember());
      await step(() => s.stopScoped());
      await step(() => s.releaseOpen());
      await step(() => s.releaseExtras());
      await step(() => s.stopEngines());
      await step(() => s.forgetAnswers());
      if (failure !== undefined) throw failure;
      return true;
    });
  }
}
