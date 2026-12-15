import { languageBreakdown } from "@vern/engine";
import { describe, expect, it } from "vitest";
import type { GrammarChange } from "./grammar-change.ts";
import { grammarChangeStatus, languageStatus, statusView } from "./status.ts";

describe("statusView lexicon notices", () => {
  it("marks the status bar and names the refusal in the tooltip", () => {
    const v = statusView([], "/p/Demo/Demo.fwdata", [
      { project: "/p/Demo.fwdata", message: "fingerprint mismatch" },
    ]);
    expect(v.text).toBe("$(book) Vern: Demo $(warning)");
    expect(v.tooltip).toContain("Demo: PanGloss refused the roots: fingerprint mismatch");
    expect(statusView([], undefined, []).text).not.toContain("warning");
  });
});

describe("statusView", () => {
  it("shows the picked project while nothing is loaded", () => {
    expect(statusView([], undefined).text).toContain("no project");
    expect(statusView([], "/p/Demo/Demo.fwdata").text).toBe("$(book) Vern: Demo");
  });

  it("shows a single loaded project's state", () => {
    expect(
      statusView(
        [{ project: "C:\\P\\Demo.fwdata", state: { kind: "loading", project: "x" } }],
        undefined,
      ).text,
    ).toBe("$(sync~spin) Vern: Demo loading");
    expect(
      statusView(
        [
          {
            project: "/p/Demo.fwdata",
            state: { kind: "ready", project: "/p/Demo.fwdata", loadMs: 89 },
          },
        ],
        undefined,
      ).text,
    ).toBe("$(check) Vern: Demo ready (89 ms)");
    const err = statusView(
      [
        {
          project: "/p/Demo.fwdata",
          state: { kind: "error", error: { code: "exited", message: "gone" } },
        },
      ],
      undefined,
    );
    expect(err.text).toBe("$(error) Vern: Demo error");
    expect(err.tooltip).toContain("Demo: exited: gone");
  });

  it("shows every loaded project, each with its own state", () => {
    const v = statusView(
      [
        { project: "/p/A.fwdata", state: { kind: "ready", project: "/p/A.fwdata", loadMs: 90 } },
        { project: "/p/B.fwdata", state: { kind: "loading", project: "/p/B.fwdata" } },
      ],
      "/p/B.fwdata",
    );
    expect(v.text).toBe("$(check) Vern: A ready (90 ms), $(sync~spin) B loading");
    expect(v.tooltip).toContain("A: loaded in 90 ms");
    expect(v.tooltip).toContain("B: loading");
  });
});

describe("languageStatus", () => {
  const sp = (language: string, chars: number) => ({
    start: 0,
    end: chars,
    chars,
    language,
    source: "markup" as const,
  });
  it("lists every language with its share, largest first", () => {
    const v = languageStatus(languageBreakdown([sp("swh", 92), sp("en", 8)]));
    expect(v?.text).toBe("$(globe) swh 92% · en 8%");
    expect(v?.tooltip).toContain("swh 92% (92 characters, 1 span)");
    expect(v?.tooltip).toContain("en 8% (8 characters, 1 span)");
  });
  it("shows one language alone and caps a long list", () => {
    expect(languageStatus(languageBreakdown([sp("swh", 5)]))?.text).toBe("$(globe) swh 100%");
    const many = languageBreakdown([sp("a", 40), sp("b", 30), sp("c", 20), sp("d", 10)]);
    expect(languageStatus(many)?.text).toBe("$(globe) a 40% · b 30% · c 20% · +1");
    expect(languageStatus(many)?.tooltip).toContain("d 10%");
  });
  it("is hidden when there is no text", () => {
    expect(languageStatus(languageBreakdown([]))).toBeUndefined();
  });
});

describe("languageStatus basis (O30)", () => {
  const sp = (language: string, chars: number) => ({
    start: 0,
    end: chars,
    chars,
    language,
    source: "markup" as const,
  });
  const b = languageBreakdown([sp("swh", 92), sp("en", 8)]);

  it("says the share is of accepted words once the check has answered", () => {
    const v = languageStatus(b, { basis: "accepted" });
    expect(v?.text).toBe("$(globe) swh 92% \u00b7 en 8%");
    expect(v?.tooltip).toContain("accepted word characters");
  });

  it("marks the declared primary language as assumed when no word was accepted", () => {
    const v = languageStatus(languageBreakdown([sp("swh", 5)]), {
      basis: "assumed",
      assumed: "swh",
    });
    expect(v?.text).toBe("$(globe) (assumed) swh");
    expect(v?.tooltip).toContain("No word was accepted");
  });

  it("keeps the declared wording before any check", () => {
    expect(languageStatus(b, { basis: "declared" })?.tooltip).not.toContain("accepted");
    expect(languageStatus(b)?.tooltip).not.toContain("accepted");
  });
});

describe("grammarChangeStatus (#327, #336)", () => {
  const at = (project: string, change: GrammarChange, time = "10:00") => ({
    project,
    change,
    time,
  });
  const changed: GrammarChange = { kind: "changed", since: 1 };

  it("is hidden while every project is as Vern read it", () => {
    expect(grammarChangeStatus([at("/p/tam/tam.fwdata", { kind: "current" })])).toBeUndefined();
    expect(grammarChangeStatus([])).toBeUndefined();
  });

  it("says in plain words that the project changed in FieldWorks, and what a reload does", () => {
    const v = grammarChangeStatus([at("/p/tam/tam.fwdata", changed, "10:05")]);
    expect(v?.text).toBe("$(warning) tam: changed in FieldWorks, click to reload");
    expect(v?.tooltip).toContain("seen at 10:05");
    expect(v?.tooltip).toContain("builds the grammar again");
    expect(v?.tooltip).toContain("never reloads by itself");
    expect(`${v?.text}${v?.tooltip}`).not.toMatch(/fwdata|LCM/i);
  });

  it("says FieldWorks is still saving when a reload was refused", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", { kind: "writing", since: 1 }, "10:06"),
    ]);
    expect(v?.text).toBe("$(sync) tam: FieldWorks is still saving, click to try again");
    expect(v?.tooltip).toContain("nothing was loaded");
  });

  it("names every project that changed, an extra one among them (#336)", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", { kind: "current" }),
      at("/p/swh/swh.fwdata", changed, "10:07"),
      at("/p/ind/ind.fwdata", changed, "10:08"),
    ]);
    expect(v?.text).toBe("$(warning) swh, ind: changed in FieldWorks, click to reload");
    expect(v?.tooltip).toContain("swh changed in FieldWorks (seen at 10:07)");
    expect(v?.tooltip).toContain("ind changed in FieldWorks (seen at 10:08)");
    expect(v?.tooltip).not.toContain("tam");
  });

  it("says which project is still being saved when only some are", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", changed),
      at("/p/swh/swh.fwdata", { kind: "writing", since: 1 }),
    ]);
    expect(v?.text).toBe(
      "$(warning) tam: changed in FieldWorks; swh: FieldWorks is still saving, click to reload",
    );
  });
});
