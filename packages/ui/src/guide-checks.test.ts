import { describe, expect, it } from "vitest";
import { checksForRevision } from "./guide-checks.ts";
import type { GuideChecksReply } from "./protocol.ts";

const reply: GuideChecksReply = {
  revision: 4,
  uri: "file:///a.fw.md",
  checks: { state: "checked", interlinears: [], unsupported: [] },
};

describe("checksForRevision", () => {
  it("shows checks only for the revision they were made for", () => {
    expect(checksForRevision(reply, { revision: 4, uri: "file:///a.fw.md" })).toBe(reply.checks);
    expect(checksForRevision(reply, { revision: 5, uri: "file:///a.fw.md" })).toBeUndefined();
    expect(checksForRevision(reply, { revision: 4, uri: "file:///b.fw.md" })).toBeUndefined();
    expect(checksForRevision(undefined, { revision: 4, uri: "file:///a.fw.md" })).toBeUndefined();
  });
});
