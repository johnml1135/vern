// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Chip,
  Codicon,
  EmptyState,
  IconButton,
  SectionHeader,
  Tabs,
  TextField,
  ToggleChip,
  TreeRow,
} from "./index.tsx";

afterEach(cleanup);

function Host() {
  const [v, setV] = useState("");
  const [aa, setAa] = useState(false);
  return (
    <TextField
      label="Find"
      value={v}
      onChange={setV}
      toggles={[{ text: "Aa", label: "Match case", pressed: aa, onToggle: setAa }]}
    />
  );
}

describe("primitives", () => {
  it("buttons have roles and variants; icon buttons are named", () => {
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick}>Accept</Button>
        <Button variant="secondary">Cancel</Button>
        <IconButton icon="close" label="Close" onClick={onClick} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Cancel" }).getAttribute("data-variant")).toBe(
      "secondary",
    );
    const close = screen.getByRole("button", { name: "Close" });
    expect(close.getAttribute("title")).toBe("Close");
    expect(close.querySelector(".codicon-close")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("text field toggles report aria-pressed and flip on click", () => {
    render(<Host />);
    fireEvent.change(screen.getByRole("textbox", { name: "Find" }), { target: { value: "ga" } });
    expect((screen.getByRole("textbox", { name: "Find" }) as HTMLInputElement).value).toBe("ga");
    const t = screen.getByRole("button", { name: "Match case" });
    expect(t.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(t);
    expect(t.getAttribute("aria-pressed")).toBe("true");
  });

  it("toggle chips switch", () => {
    const on = vi.fn();
    render(
      <ToggleChip pressed={false} onToggle={on}>
        Maybe
      </ToggleChip>,
    );
    const b = screen.getByRole("button", { name: "Maybe" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(b);
    expect(on).toHaveBeenCalledWith(true);
  });

  it("chip, badge, codicon and header render", () => {
    render(
      <>
        <Chip tone="ok">parsed</Chip>
        <Badge title="Count">3</Badge>
        <Codicon name="info" label="Info" />
        <SectionHeader actions={<IconButton icon="refresh" label="Refresh" />}>Roots</SectionHeader>
      </>,
    );
    expect(screen.getByText("parsed").getAttribute("data-tone")).toBe("ok");
    expect(screen.getByTitle("Count").textContent).toBe("3");
    expect(screen.getByRole("img", { name: "Info" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Roots/ })).toBeTruthy();
  });

  it("tree rows expand, select and indent", () => {
    const toggle = vi.fn();
    render(
      <TreeRow label="words.txt" description="3" expanded={false} depth={1} onToggle={toggle} />,
    );
    const row = screen.getByRole("treeitem");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.getAttribute("aria-level")).toBe("2");
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("tree rows carry a title and their position in the set", () => {
    render(<TreeRow label="w" title="the full text" posInSet={3} setSize={40} />);
    const row = screen.getByRole("treeitem");
    expect(row.getAttribute("title")).toBe("the full text");
    expect(row.getAttribute("aria-posinset")).toBe("3");
    expect(row.getAttribute("aria-setsize")).toBe("40");
  });

  it("tabs select", () => {
    const sel = vi.fn();
    render(
      <Tabs
        label="Parses"
        idPrefix="p"
        selected="a"
        onSelect={sel}
        tabs={[
          { id: "a", label: "Parse 1" },
          { id: "b", label: "Parse 2" },
        ]}
      />,
    );
    expect(screen.getByRole("tab", { name: "Parse 1" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Parse 2" }));
    expect(sel).toHaveBeenCalledWith("b");
  });

  it("empty state offers its action", () => {
    const go = vi.fn();
    render(
      <EmptyState icon="search" action={{ label: "Open settings", onClick: go }}>
        Nothing yet
      </EmptyState>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(go).toHaveBeenCalled();
    expect(screen.getByText("Nothing yet")).toBeTruthy();
  });
});
