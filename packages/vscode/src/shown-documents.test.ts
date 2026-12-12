import { describe, expect, it } from "vitest";
import {
  LIVE_GUIDE_VIEW_TYPE,
  shownIn,
  type TabGroupView,
  type TabInputView,
} from "./shown-documents.ts";

const tab = (input: TabInputView, isActive = true) => ({ isActive, input });
const text = (uri: string, isActive = true) => tab({ kind: "text", uri }, isActive);
const custom = (uri: string, viewType: string) => tab({ kind: "custom", uri, viewType });
const group = (...tabs: TabGroupView["tabs"][number][]): TabGroupView => ({ tabs });

describe("shownIn", () => {
  it("counts the active tab of every group, and both sides of a diff", () => {
    const shown = shownIn([
      group(text("file:///a.txt"), text("file:///hidden.txt", false)),
      group(tab({ kind: "diff", original: "file:///old.txt", modified: "file:///new.txt" })),
    ]);
    expect([...shown].sort()).toEqual(["file:///a.txt", "file:///new.txt", "file:///old.txt"]);
  });

  it("counts a document open only in vern's live Guide editor, and no other custom editor", () => {
    const shown = shownIn([
      group(custom("file:///g.fw.md", LIVE_GUIDE_VIEW_TYPE)),
      group(custom("file:///x.png", "imagePreview")),
      group(tab({ kind: "other" })),
    ]);
    expect([...shown]).toEqual(["file:///g.fw.md"]);
  });

  it("does not count a live Guide editor tab that is behind another tab", () => {
    const shown = shownIn([
      group(
        { ...custom("file:///g.fw.md", LIVE_GUIDE_VIEW_TYPE), isActive: false },
        text("file:///a.txt"),
      ),
    ]);
    expect([...shown]).toEqual(["file:///a.txt"]);
  });

  it("stops counting a document when its tab closes", () => {
    expect(shownIn([group(text("file:///a.txt"))]).has("file:///a.txt")).toBe(true);
    expect(shownIn([group()]).size).toBe(0);
  });
});
