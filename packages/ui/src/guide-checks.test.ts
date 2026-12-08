import { describe, expect, it } from "vitest";
import { checksForRevision } from "./guide-checks.ts";
import type { GuideChecksReply } from "./protocol.ts";

const reply: GuideChecksReply = {
  revision: 4,
  checks: { state: "checked", interlinears: [], unsupported: [] },
};

describe("checksForRevision", () => {
  it("shows checks only for the revision they were made for", () => {
    expect(checksForRevision(reply, 4)).toBe(reply.checks);
    expect(checksForRevision(reply, 5)).toBeUndefined();
    expect(checksForRevision(undefined, 4)).toBeUndefined();
  });
});
