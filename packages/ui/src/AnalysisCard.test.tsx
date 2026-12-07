// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AnalysisCard } from "./AnalysisCard.tsx";
import { sampleAnalysis } from "./sample.ts";

afterEach(cleanup);

describe("AnalysisCard", () => {
  it("renders word, morphemes and glosses", () => {
    render(<AnalysisCard analysis={sampleAnalysis} />);
    expect(screen.getByRole("heading", { name: "bakhanhun" })).toBeTruthy();
    const reading = screen.getByRole("list", { name: "Reading 1" });
    const items = within(reading).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["ba-PLpfx", "khanhousen", "-hunLOCsfx"]);
    expect(items[2]?.getAttribute("data-guessed")).toBe("true");
  });

  it("says so when there is no reading", () => {
    render(<AnalysisCard analysis={{ word: "zzz", readings: [] }} />);
    expect(screen.getByText("No analysis")).toBeTruthy();
  });
});
