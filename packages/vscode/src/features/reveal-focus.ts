/** How long after the search command's reveal call returns that VS Code's visibility event is still taken as that reveal's. */
const SETTLE_MS = 10;

/**
 * Decides when revealing the Search view puts the cursor in its query box: for the Vern icon or the
 * view's tab, yes; for the reveal the search command makes after taking the query in an input box,
 * no (the person wants to see the results, not retype).
 */
export class RevealFocus {
  private quiet = false;
  private readonly post: () => void;
  constructor(post: () => void) {
    this.post = post;
  }

  /** The view became visible. */
  revealed(): void {
    if (!this.quiet) this.post();
  }

  /** Runs `reveal`, which shows the view; the visibility change it causes posts nothing. */
  async quietly<T>(reveal: () => PromiseLike<T>): Promise<T> {
    this.quiet = true;
    try {
      return await reveal();
    } finally {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      this.quiet = false;
    }
  }
}
