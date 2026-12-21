import { describe, expect, test } from "vitest";
import { parseLdml } from "../src/ldml.ts";

const ldml = (order: string) => `<ldml><layout><orientation>${order}</orientation></layout></ldml>`;

describe("parseLdml direction", () => {
  test.each([
    ["left-to-right", "ltr", false],
    ["right-to-left", "rtl", true],
  ] as const)("%s is declared", (order, direction, rtl) => {
    expect(parseLdml(ldml(`<characterOrder>${order}</characterOrder>`))).toEqual({
      rtl,
      direction,
    });
  });

  test.each(["", "<characterOrder>top-to-bottom</characterOrder>"])("is absent for %j", (order) => {
    expect(parseLdml(ldml(order))).toEqual({ rtl: false });
  });
});
