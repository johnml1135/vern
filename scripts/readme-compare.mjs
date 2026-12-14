// The README picture change rule, split out of screenshots.mjs so a test can hold it.
// A picture counts as changed when more than `changeLimit` pixels differ (after the 2% colour fuzz and the masks).
// The limit is a share of the picture capped by an absolute count: on the big pictures the share alone was 7 to 13
// times the measured noise (46 px at most, 0 after #299) and let one missing squiggle (about 100 px) pass (#300).
export const NOISE_SHARE = 0.0005;
export const NOISE_MAX_PX = 50;

export function changeLimit(width, height) {
  return Math.min(Math.floor(NOISE_SHARE * width * height), NOISE_MAX_PX);
}

// ImageMagick -draw arguments that paint each "WxH+X+Y" zone black.
export function maskArgs(masks) {
  const paint = ["-fill", "black"];
  for (const r of masks) {
    const [size, x, y] = r.split("+");
    const [mw, mh] = size.split("x").map(Number);
    paint.push("-draw", `rectangle ${x},${y} ${Number(x) + mw - 1},${Number(y) + mh - 1}`);
  }
  return paint;
}
