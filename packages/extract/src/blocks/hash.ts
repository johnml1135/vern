/**
 * A 128-bit hash that takes its text in pieces, so hashing a 10 MB block can yield between steps. Not a security hash:
 * a block's name only has to differ when its text differs (cyrb128, public domain; four 32-bit lanes). At a million
 * blocks the chance of a collision, which would show one block another's findings, is about 10^-27.
 */
export class Hasher {
  private h1 = 1779033703;
  private h2 = 3144134277;
  private h3 = 1013904242;
  private h4 = 2773480762;

  /** Mixes in `text` (any length; cut it where you like, the hash is the same). Returns `this`. */
  update(text: string): this {
    let { h1, h2, h3, h4 } = this;
    for (let i = 0; i < text.length; i++) {
      const k = text.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
      h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
      h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
    this.h4 = h4;
    return this;
  }

  /** The 32 hex digits for everything so far; the hasher is not changed. */
  digest(): string {
    let { h1, h2, h3, h4 } = this;
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    const a = (h1 ^ h2 ^ h3 ^ h4) >>> 0;
    const b = (h2 ^ a) >>> 0;
    const c = (h3 ^ a) >>> 0;
    const d = (h4 ^ a) >>> 0;
    return [a, b, c, d].map((n) => n.toString(16).padStart(8, "0")).join("");
  }
}

/** A hash of one string, for the places that have it whole. */
export function hashText(text: string): string {
  return new Hasher().update(text).digest();
}
