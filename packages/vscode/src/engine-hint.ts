/** Where the hint shows; the extension backs it with a status-bar item. */
export interface HintSink {
  show(message: string): void;
  hide(): void;
}

/** Consecutive quiet failures before the hint shows: one failed hover is not worth a status-bar item. */
export const HINT_AFTER = 3;

/**
 * Hover and cursor follow fail quietly (the output channel); when that keeps happening the user
 * sees an empty hover and no reason, so one status-bar hint shows until the engine answers again.
 */
export class EngineHint {
  #failures = 0;
  #shown: string | undefined;
  readonly #sink: HintSink;

  constructor(sink: HintSink) {
    this.#sink = sink;
  }

  failed(message: string): void {
    this.#failures++;
    if (this.#failures < HINT_AFTER || this.#shown === message) return;
    this.#shown = message;
    this.#sink.show(message);
  }

  recovered(): void {
    this.#failures = 0;
    if (this.#shown === undefined) return;
    this.#shown = undefined;
    this.#sink.hide();
  }
}
