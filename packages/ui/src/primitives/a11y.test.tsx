// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActionBar,
  Alert,
  Meter,
  TabPanel,
  Tabs,
  TextField,
  ToggleChip,
  Tree,
  TreeRow,
  tabId,
  tabPanelId,
} from "./index.tsx";

afterEach(cleanup);

const TABS = [
  { id: "a", label: "One" },
  { id: "b", label: "Two" },
  { id: "c", label: "Three" },
];

function TabsHost({ onSelect }: { onSelect?: (id: string) => void }) {
  const [sel, setSel] = useState("a");
  return (
    <>
      <Tabs
        label="T"
        idPrefix="t"
        tabs={TABS}
        selected={sel}
        onSelect={(id) => {
          setSel(id);
          onSelect?.(id);
        }}
      />
      <TabPanel idPrefix="t" id={sel}>
        panel {sel}
      </TabPanel>
    </>
  );
}

describe("Tabs", () => {
  it("uses a roving tabindex", () => {
    render(<TabsHost />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  });

  it("moves with arrows, Home and End, wrapping, and focuses the new tab", () => {
    render(<TabsHost />);
    const tabs = screen.getAllByRole("tab");
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: "ArrowRight" });
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: "End" });
    expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[2] as HTMLElement, { key: "ArrowRight" });
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: "ArrowLeft" });
    expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[2] as HTMLElement, { key: "Home" });
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("wires aria-controls to the real tabpanel, labelled by its tab", () => {
    render(<TabsHost />);
    const tab = screen.getByRole("tab", { name: "One" });
    const panel = screen.getByRole("tabpanel");
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.id).toBe(tabPanelId("t", "a"));
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(tab.id).toBe(tabId("t", "a"));
  });
});

function Kids({ onAct }: { onAct: () => void }) {
  return (
    <Tree label="Files">
      <TreeRow label="a.txt" expanded depth={0} onToggle={() => {}}>
        <button type="button" onClick={onAct}>
          act
        </button>
      </TreeRow>
      <TreeRow label="hit 1" depth={1} />
      <TreeRow label="b.txt" expanded={false} depth={0} onToggle={() => {}} />
    </Tree>
  );
}

describe("Tree", () => {
  it("is a role=tree with one tab stop", () => {
    render(<Kids onAct={() => {}} />);
    expect(screen.getByRole("tree", { name: "Files" })).toBeTruthy();
    const items = screen.getAllByRole("treeitem");
    expect(items.map((i) => i.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  });

  it("moves with Up, Down, Home and End and moves the tab stop", () => {
    render(<Kids onAct={() => {}} />);
    const [a, hit, b] = screen.getAllByRole("treeitem") as HTMLElement[];
    a?.focus();
    fireEvent.keyDown(a as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(hit);
    expect(hit?.getAttribute("tabindex")).toBe("0");
    expect(a?.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(hit as HTMLElement, { key: "End" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(b as HTMLElement, { key: "ArrowUp" });
    expect(document.activeElement).toBe(hit);
    fireEvent.keyDown(hit as HTMLElement, { key: "Home" });
    expect(document.activeElement).toBe(a);
  });

  it("Right on an open row enters its child; Left on a leaf goes to its parent", () => {
    render(<Kids onAct={() => {}} />);
    const [a, hit] = screen.getAllByRole("treeitem") as HTMLElement[];
    fireEvent.keyDown(a as HTMLElement, { key: "ArrowRight" });
    expect(document.activeElement).toBe(hit);
    fireEvent.keyDown(hit as HTMLElement, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(a);
  });

  it("Left collapses an open row and Right opens a closed one", () => {
    const toggle = vi.fn();
    render(
      <Tree label="T">
        <TreeRow label="o" expanded onToggle={toggle} />
        <TreeRow label="c" expanded={false} onToggle={toggle} />
      </Tree>,
    );
    const [o, c] = screen.getAllByRole("treeitem") as HTMLElement[];
    fireEvent.keyDown(o as HTMLElement, { key: "ArrowLeft" });
    fireEvent.keyDown(c as HTMLElement, { key: "ArrowRight" });
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("keeps clicks and keys of nested action buttons off the row", () => {
    const toggle = vi.fn();
    const act = vi.fn();
    render(
      <Tree label="T">
        <TreeRow label="r" expanded={false} onToggle={toggle} onClick={toggle}>
          <button type="button" onClick={act}>
            act
          </button>
        </TreeRow>
      </Tree>,
    );
    const b = screen.getByRole("button", { name: "act" });
    fireEvent.keyDown(b, { key: "Enter" });
    fireEvent.keyDown(b, { key: "ArrowRight" });
    fireEvent.keyDown(b, { key: " " });
    fireEvent.click(b);
    expect(act).toHaveBeenCalledTimes(1);
    expect(toggle).not.toHaveBeenCalled();
  });
});

describe("view hooks", () => {
  it("TextField forwards ref, autoFocus, onKeyDown and input props", () => {
    const ref = createRef<HTMLInputElement>();
    const kd = vi.fn();
    render(
      <TextField
        ref={ref}
        label="Find"
        value=""
        onChange={() => {}}
        autoFocus
        onKeyDown={kd}
        disabled={false}
        id="find"
      />,
    );
    const input = screen.getByRole("textbox", { name: "Find" });
    expect(ref.current).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.id).toBe("find");
    fireEvent.keyDown(input, { key: "x" });
    expect(kd).toHaveBeenCalled();
  });

  it("ToggleChip accepts a title", () => {
    render(
      <ToggleChip pressed={false} onToggle={() => {}} title="Show maybes">
        Maybe
      </ToggleChip>,
    );
    expect(screen.getByRole("button", { name: "Maybe" }).getAttribute("title")).toBe("Show maybes");
  });

  it("Alert is an alert for errors and a status otherwise", () => {
    render(
      <>
        <Alert tone="error">bad</Alert>
        <Alert>fine</Alert>
      </>,
    );
    expect(screen.getByRole("alert").textContent).toBe("bad");
    expect(screen.getByRole("status").textContent).toBe("fine");
  });

  it("Meter is a named progressbar", () => {
    render(<Meter label="Parsed" value={3} max={10} />);
    const m = screen.getByRole("progressbar", { name: "Parsed" });
    expect(m.getAttribute("aria-valuenow")).toBe("3");
    expect(m.getAttribute("aria-valuemax")).toBe("10");
  });

  it("ActionBar is a sticky named toolbar", () => {
    render(
      <ActionBar label="Selection">
        <button type="button">Accept</button>
      </ActionBar>,
    );
    const bar = screen.getByRole("toolbar", { name: "Selection" });
    expect(bar.className).toContain("vern-actionbar");
    expect(bar.querySelector("button")).toBeTruthy();
  });
});
