// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InterlinearView } from "./InterlinearView.tsx";
import { wordKey } from "./interlinear-doc.ts";
import type {
  InterlinearDocPayload,
  InterlinearStatusPayload,
  InterlinearWordState,
} from "./protocol.ts";

afterEach(cleanup);

function makeDoc(overrides: Partial<InterlinearDocPayload> = {}): InterlinearDocPayload {
  const text = "\\v 1 alikuwa kitu";
  return {
    uri: "file:///john1.usfm",
    version: 3,
    text,
    spans: [
      {
        start: 5,
        end: 12,
        text: "alikuwa",
        project: "swh",
        lang: "sw",
        key: wordKey("swh", "sw", "alikuwa"),
      },
      {
        start: 13,
        end: 17,
        text: "kitu",
        project: "swh",
        lang: "sw",
        key: wordKey("swh", "sw", "kitu"),
      },
    ],
    mode: "glosses",
    project: "Swahili",
    hasProject: true,
    ...overrides,
  };
}

const defaultGlosses: Record<string, InterlinearWordState> = {
  [wordKey("swh", "sw", "alikuwa")]: {
    state: "parsed",
    readings: [
      { morph: "a-li-kuw-a", gloss: "SM.3SG.1-PST-be-IND" },
      { morph: "a-li-ku-wa", gloss: "SM.3SG.1-PST-INF-be" },
    ],
  },
  [wordKey("swh", "sw", "kitu")]: {
    state: "unknown",
    readings: [],
  },
};

const defaultStatus: InterlinearStatusPayload = { busy: false, glossed: 1, total: 2 };

describe("InterlinearView", () => {
  it("renders glosses mode with Leipzig tag/stem styling, unknown mark, and stats", () => {
    const { container } = render(
      <InterlinearView
        doc={makeDoc({ mode: "glosses" })}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText("1 / 2 glossed")).toBeTruthy();
    expect(screen.getByText("SM.3SG.1").className).toBe("vern-il-tag");
    expect(screen.getByText("be").className).toBe("vern-il-stem");
    expect(container.querySelector(".vern-il-morph")).toBeNull();
    expect(container.querySelector(".vern-il-unknown")?.textContent).toBe("?");
  });

  it("renders morphemes-only and both modes", () => {
    const { container, rerender } = render(
      <InterlinearView
        doc={makeDoc({ mode: "morphemes" })}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText("a-li-kuw-a")).toBeTruthy();
    expect(container.querySelector(".vern-il-gloss")).toBeNull();

    rerender(
      <InterlinearView
        doc={makeDoc({ mode: "both" })}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText("a-li-kuw-a")).toBeTruthy();
    expect(screen.getByText("SM.3SG.1")).toBeTruthy();
  });

  it("cycles alternative readings locally when clicking the count pill", () => {
    render(
      <InterlinearView
        doc={makeDoc({ mode: "glosses" })}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText("IND")).toBeTruthy();
    const pill = screen.getByRole("button", { name: /2 readings for alikuwa/i });
    fireEvent.click(pill);
    expect(screen.getByText("INF")).toBeTruthy();
  });

  it("calls onSetMode and onClose from the top bar", () => {
    const onSetMode = vi.fn();
    const onClose = vi.fn();
    render(
      <InterlinearView
        doc={makeDoc()}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={onSetMode}
        onClose={onClose}
        onEdit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("interlinear-mode-both"));
    expect(onSetMode).toHaveBeenCalledWith("both");
    fireEvent.click(screen.getByTestId("interlinear-toggle-off"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("commits inline word edits with exact document version and UTF-16 offsets", () => {
    const onEdit = vi.fn();
    render(
      <InterlinearView
        doc={makeDoc()}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "alikuwa" }));
    const input = screen.getByLabelText("Edit word alikuwa") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "walikuwa" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onEdit).toHaveBeenCalledWith({
      version: 3,
      start: 5,
      end: 12,
      text: "walikuwa",
    });
  });

  it("commits inline word edit immediately on space to split words", () => {
    const onEdit = vi.fn();
    render(
      <InterlinearView
        doc={makeDoc()}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "kitu" }));
    const input = screen.getByLabelText("Edit word kitu") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "ki tu" } });
    expect(onEdit).toHaveBeenCalledWith({
      version: 3,
      start: 13,
      end: 17,
      text: "ki tu",
    });
  });

  it("shows empty-project notice and hides gloss rows when no project is open", () => {
    const { container } = render(
      <InterlinearView
        doc={makeDoc({ hasProject: false, project: undefined })}
        glosses={{}}
        status={{ busy: false, glossed: 0, total: 0 }}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText("Open a FieldWorks project to see glosses")).toBeTruthy();
    expect(container.querySelector(".vern-il-sub")).toBeNull();
  });

  it("renders error state with ! and error tooltip instead of ?", () => {
    const { container } = render(
      <InterlinearView
        doc={makeDoc({ mode: "glosses" })}
        glosses={{
          [wordKey("swh", "sw", "alikuwa")]: {
            state: "error",
            readings: [],
            error: "engine crashed",
          },
        }}
        status={{ busy: false, glossed: 0, total: 2, message: "engine crashed" }}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    const errEl = container.querySelector(".vern-il-error");
    expect(errEl?.textContent).toBe("!");
    expect(errEl?.getAttribute("title")).toBe("engine crashed");
    expect(screen.getByText("engine crashed")).toBeTruthy();
  });

  it("allows clicking raw non-vernacular segments to edit the raw line", () => {
    const onEdit = vi.fn();
    render(
      <InterlinearView
        doc={makeDoc()}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /\\v 1/ }));
    const input = screen.getByLabelText("Raw text for line 1") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "\\v 2 alikuwa kitu" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith({
      version: 3,
      start: 0,
      end: 17,
      text: "\\v 2 alikuwa kitu",
    });
  });

  it("guards Escape against blur commit and ignores keys during IME composition", () => {
    const onEdit = vi.fn();
    render(
      <InterlinearView
        doc={makeDoc()}
        glosses={defaultGlosses}
        status={defaultStatus}
        onSetMode={vi.fn()}
        onClose={vi.fn()}
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "alikuwa" }));
    const input = screen.getByLabelText("Edit word alikuwa") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "walikuwa" } });
    // Composing Enter must not commit
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onEdit).not.toHaveBeenCalled();
    // Escape cancels and subsequent blur must not commit
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("debounces scroll visibleLines updates", () => {
    vi.useFakeTimers();
    try {
      const onVisibleLines = vi.fn();
      const { container } = render(
        <InterlinearView
          doc={makeDoc()}
          glosses={defaultGlosses}
          status={defaultStatus}
          onSetMode={vi.fn()}
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onVisibleLines={onVisibleLines}
        />,
      );
      onVisibleLines.mockClear();
      const scroller = container.querySelector(".vern-il-editor") as HTMLElement;
      fireEvent.scroll(scroller);
      fireEvent.scroll(scroller);
      expect(onVisibleLines).not.toHaveBeenCalled();
      vi.advanceTimersByTime(120);
      // Same range as initial mount is deduplicated
      expect(onVisibleLines).toHaveBeenCalledTimes(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
