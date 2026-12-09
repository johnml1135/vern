// ISO 9995 key positions on a staggered grid, in key widths. Row E is the number row, D the Q row, C the
// home row, B the bottom row; each row starts a little further right, as on a real keyboard.
const ROW: Record<string, { y: number; offset: number }> = {
  E: { y: 0, offset: 0 },
  D: { y: 1, offset: 0.5 },
  C: { y: 2, offset: 0.75 },
  B: { y: 3, offset: 1.25 },
};

/** Centre of the key at an ISO position, or undefined for a position that is not a character key (space, ...). */
export function keyPosition(iso: string): { x: number; y: number } | undefined {
  const m = /^([EDCB])(\d{2})$/.exec(iso);
  const row = m?.[1] ? ROW[m[1]] : undefined;
  if (!m?.[2] || !row) return undefined;
  return { x: row.offset + Number(m[2]), y: row.y };
}

export function keyDistance(a: string, b: string): number | undefined {
  const p = keyPosition(a);
  const q = keyPosition(b);
  if (!p || !q) return undefined;
  return Math.hypot(p.x - q.x, p.y - q.y);
}
