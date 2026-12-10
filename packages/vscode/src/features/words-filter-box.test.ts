import { describe, expect, it, vi } from "vitest";
import { NO_FILTER } from "../words-controller.ts";

const h = vi.hoisted(() => {
  type Fn = (...a: never[]) => void;
  const box = {
    validationMessage: undefined as string | undefined,
    value: "",
    buttons: [] as unknown[],
    title: "",
    prompt: "",
    disposed: false,
    on: {} as Record<string, Fn>,
    onDidChangeValue(f: Fn) {
      box.on.change = f;
    },
    onDidTriggerButton(f: Fn) {
      box.on.button = f;
    },
    onDidAccept(f: Fn) {
      box.on.accept = f;
    },
    onDidHide(f: Fn) {
      box.on.hide = f;
    },
    show() {},
    dispose() {
      box.disposed = true;
    },
  };
  return { box };
});

vi.mock("vscode", () => ({
  ThemeIcon: class {
    id: string;
    constructor(id: string) {
      this.id = id;
    }
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
  },
  window: { createInputBox: () => h.box },
}));

const { askFilter } = await import("./words.ts");

describe("the Words filter box", () => {
  it("stays open with its message on Enter over an invalid regex, and accepts once it is valid", async () => {
    const result = askFilter(NO_FILTER);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    (h.box.on.change as (v: string) => void)("(");
    expect(h.box.validationMessage).toBeTruthy();
    (h.box.on.accept as () => void)();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(h.box.disposed).toBe(false);
    (h.box.on.change as (v: string) => void)("^ta");
    expect(h.box.validationMessage).toBeUndefined();
    (h.box.on.accept as () => void)();
    expect(await result).toEqual({ ...NO_FILTER, text: "^ta" });
  });
});
