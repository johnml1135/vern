import { describe, expect, it } from "vitest";
import { webviewHtml } from "./html.ts";

describe("webviewHtml", () => {
  it("allows only the nonce'd script", () => {
    const html = webviewHtml({
      nonce: "abc",
      cspSource: "vsc:",
      scriptUri: "s.js",
      styleUri: "s.css",
    });
    expect(html).toContain("script-src 'nonce-abc'");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).toContain("base-uri 'none'");
    expect(html).toContain('<script nonce="abc" src="s.js">');
  });
});
