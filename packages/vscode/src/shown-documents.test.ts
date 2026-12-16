import { describe, expect, it } from "vitest";
import {
  shownIn,
  type TabGroupView,
  type TabInputView,
} from "./shown-documents.ts";

const tab = (input: TabInputView, isActive = true) => ({ isActive, input });
const text = (uri: string, isActive = true) => tab({ kind: "text", uri }, isActive);
const group = (...tabs: TabGroupView["tabs"][number][]): TabGroupView => ({ tabs });

describe("shownIn", () => {
  it("counts the active tab of every group, and both sides of a diff", () => {
    const shown = shownIn([
      group(text("file:///a.txt"), text("file:///hidden.txt", false)),
      group(tab({ kind: "diff", original: "file:///old.txt", modified: "file:///new.txt" })),
    ]);
    expect([...shown].sort()).toEqual(["file:///a.txt", "file:///new.txt", "file:///old.txt"]);
  });

  it("does not count a document whose tab is behind another tab", () => {
    const shown = shownIn([group(text("file:///g.md", false), text("file:///a.txt"))]);
    expect([...shown]).toEqual(["file:///a.txt"]);
  });

  it("counts no other kind of tab", () => {
    expect(shownIn([group(tab({ kind: "other" }))]).size).toBe(0);
  });

  it("stops counting a document when its tab closes", () => {
    expect(shownIn([group(text("file:///a.txt"))]).has("file:///a.txt")).toBe(true);
    expect(shownIn([group()]).size).toBe(0);
  });
});
