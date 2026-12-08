import type { GuideChecks } from "@vern/fwmd";
import type { GuideChecksReply } from "./protocol.ts";

/** Checks of another revision would mark the wrong blocks, so they are not shown. */
export function checksForRevision(
  reply: GuideChecksReply | undefined,
  revision: number,
): GuideChecks | undefined {
  return reply?.revision === revision ? reply.checks : undefined;
}
