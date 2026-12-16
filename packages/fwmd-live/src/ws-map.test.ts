import { describe, expect, it } from "vitest";
import { pageWritingSystems } from "./ws-map.ts";

describe("the project's writing systems as the page reads them (#319)", () => {
  it("keys by tag, reads dir as direction and leaves an empty font out", () => {
    expect(
      pageWritingSystems({
        "tam-fonipa": { lang: "ta-fonipa", dir: "ltr", font: "" },
        arb: { lang: "ar", dir: "rtl", font: "Scheherazade New" },
      }),
    ).toEqual({
      "ta-fonipa": { direction: "ltr" },
      ar: { direction: "rtl", font: "Scheherazade New" },
    });
  });
});
