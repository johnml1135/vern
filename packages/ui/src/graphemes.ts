export function snapToGraphemes(_text: string, start: number, end: number): [number, number] {
  return [start, end];
}
export function markRange(word: string, needle: string): [number, number] | undefined {
  if (needle === "") return undefined;
  const at = word.toLowerCase().indexOf(needle);
  return at < 0 ? undefined : [at, at + needle.length];
}
