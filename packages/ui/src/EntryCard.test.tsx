// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Entry } from "@vern/fieldworks/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntryCard, silfwLink } from "./EntryCard.tsx";
import { arabicEntries, arabicWs, indonesianWs, sampleEntries } from "./sample.ts";

afterEach(cleanup);

const meN = sampleEntries[0] as Entry;

describe("EntryCard", () => {
  it("shows the headword with its markers, the morph type, senses and allomorphs", () => {
    render(<EntryCard entry={meN} ws={indonesianWs} />);
    expect(screen.getByRole("heading", { name: "meN-" })).toBeTruthy();
    expect(screen.getByText("prefix")).toBeTruthy();
    const senses = screen.getByRole("list", { name: "Senses" });
    expect(within(senses).getByText("AV")).toBeTruthy();
    expect(within(senses).getByText("v")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Allomorphs" }).textContent).toBe("meⁿ-");
  });

  it("highlights the sense by senseId, else by msaId", () => {
    const two: Entry = {
      ...meN,
      senses: [
        { id: "s1", gloss: { en: "one" }, msaId: "m1" },
        { id: "s2", gloss: { en: "two" }, msaId: "m2" },
      ],
    };
    const { container, rerender } = render(
      <EntryCard entry={two} ws={indonesianWs} match={{ senseId: "s2", msaId: "m1" }} />,
    );
    expect(container.querySelector("[data-chosen='true']")?.textContent).toContain("two");
    rerender(<EntryCard entry={two} ws={indonesianWs} match={{ msaId: "m1" }} />);
    expect(container.querySelector("[data-chosen='true']")?.textContent).toContain("one");
    rerender(<EntryCard entry={two} ws={indonesianWs} />);
    expect(container.querySelector("[data-chosen='true']")).toBeNull();
  });

  it("makes the matched allomorph bold", () => {
    const entry: Entry = {
      ...meN,
      allomorphs: [
        { id: "a1", form: { id: "me" }, morphType: {} },
        { id: "a2", form: { id: "mem" }, morphType: {} },
      ],
    };
    const { container } = render(
      <EntryCard entry={entry} ws={indonesianWs} match={{ formId: "a2" }} />,
    );
    const matched = container.querySelectorAll("[data-matched='true']");
    expect(matched).toHaveLength(1);
    expect(matched[0]?.textContent).toBe("mem");
  });

  it("leaves out empty rows", () => {
    const bare: Entry = {
      id: "e",
      headword: { id: "x" },
      lexemeForm: { id: "x" },
      morphType: {},
      allomorphs: [],
      senses: [{ id: "s", gloss: { en: "thing" } }],
      entryRefs: [],
    };
    const { container } = render(<EntryCard entry={bare} ws={indonesianWs} />);
    expect(screen.queryByRole("list", { name: "Allomorphs" })).toBeNull();
    expect(container.querySelector(".vern-entry-def")).toBeNull();
    expect(container.querySelector(".vern-entry-copy")).toBeNull();
    expect(within(container).queryByTitle("Morph type")).toBeNull();
  });

  it("reports a failed copy instead of failing silently", async () => {
    const link = silfwLink("P", meN.id);
    const onCopy = vi.fn().mockRejectedValue(new Error("denied"));
    render(<EntryCard entry={meN} ws={indonesianWs} link={link} onCopyLink={onCopy} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy silfw link" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("copies the silfw link", () => {
    const onCopy = vi.fn();
    const link = silfwLink("My Project", meN.id);
    render(<EntryCard entry={meN} ws={indonesianWs} link={link} onCopyLink={onCopy} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy silfw link" }));
    expect(onCopy).toHaveBeenCalledWith(link);
    // FieldWorks's form (FwLinkArgs.ToString; fwmd silfwUrl): the whole query percent-encoded.
    expect(link).toBe(
      `silfw://localhost/link?database%3dMy%20Project%26tool%3dlexiconEdit%26guid%3d${meN.id}%26tag%3d`,
    );
  });

  it("offers an analysis-language dropdown when there are several", () => {
    const ws = [
      ...indonesianWs,
      { id: "fr", kind: "analysis" as const, rtl: false, isDefault: false, ldml: "none" as const },
    ];
    const entry: Entry = { ...meN, morphType: { en: "prefix", fr: "préfixe" } };
    render(<EntryCard entry={entry} ws={ws} />);
    expect(screen.getByText("prefix")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Analysis language"), { target: { value: "fr" } });
    expect(screen.getByText("préfixe")).toBeTruthy();
  });

  it("renders right-to-left forms with isolation", () => {
    const entry = arabicEntries[0] as Entry;
    const { container } = render(<EntryCard entry={entry} ws={arabicWs} />);
    const allo = container.querySelector(".vern-entry-allo [lang='ar']") as HTMLElement;
    expect(allo.getAttribute("dir")).toBe("rtl");
    expect(allo.querySelector("bdi")?.textContent).toBe("-هم");
  });
});
