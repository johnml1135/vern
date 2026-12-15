import { describe, expect, it } from "vitest";
import {
  LIVE_GUIDE_VIEW_TYPE,
  pickCopy,
  replacesDirtyTextTab,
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

describe("which live copy takes a reveal (#273)", () => {
  const copies = [{ col: 1 }, { col: 2 }, { col: 3 }];
  const col = (c: { col: number }) => c.col;
  it("is the copy in the column the click opened in", () => {
    expect(pickCopy(copies, col, 2)).toBe(copies[1]);
  });
  it("is the copy last focused when no column matches or the column is unknown", () => {
    expect(pickCopy(copies, col, 9)).toBe(copies[2]);
    expect(pickCopy(copies, col, undefined)).toBe(copies[2]);
  });
  it("is nothing without a copy", () => {
    expect(pickCopy([], col, 1)).toBeUndefined();
  });
});

describe("which hosts replace a dirty text tab without a prompt (#399)", () => {
  it("is 1.119 and later", () => {
    expect(replacesDirtyTextTab("1.119.0")).toBe(true);
    expect(replacesDirtyTextTab("1.150.2")).toBe(true);
    expect(replacesDirtyTextTab("2.0.0")).toBe(true);
  });
  it("is not 1.118 and earlier, including the oldest supported 1.100", () => {
    expect(replacesDirtyTextTab("1.118.9")).toBe(false);
    expect(replacesDirtyTextTab("1.100.0")).toBe(false);
  });
  it("is not a version it cannot read", () => {
    expect(replacesDirtyTextTab("")).toBe(false);
    expect(replacesDirtyTextTab("insiders")).toBe(false);
  });
});
