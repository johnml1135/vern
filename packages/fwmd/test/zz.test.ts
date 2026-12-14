import { it } from "vitest";
import { parse, serialize } from "../src/index.ts";

it("x", () => {
  for (const b of [
    "x [a]{zzz=1} y",
    "x [a]{.extra} y",
    "x [a]{#id} y",
    "x [a]{ws=ar} y",
    "[a]{ws=ar} x",
    "[a]{lang=seh} y [a]{zzz=1}",
    "[e]{x=}",
    "[d]{lang=q q}",
  ]) {
    const t = "---\nfwmd: 1\n---\n\n" + b + "\n";
    const d = parse(t);
    console.log(
      JSON.stringify(b),
      "=>",
      JSON.stringify(serialize(d).split("---\n\n")[1]),
      JSON.stringify((d.blocks[0] as any).runs),
      d.findings.map((f) => f.id),
    );
  }
});
