import { describe, expect, it, vi } from "vitest";
import { notifyUnsaved, UNSAVED_NOTICE } from "./unsaved-notice.ts";

describe("notifyUnsaved", () => {
  it("shows the unsaved-edits notice once", () => {
    const show = vi.fn();
    notifyUnsaved(show);
    expect(show).toHaveBeenCalledExactlyOnceWith(UNSAVED_NOTICE);
    expect(UNSAVED_NOTICE).toMatch(/unsaved/);
  });
});
