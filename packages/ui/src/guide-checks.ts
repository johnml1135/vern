import type { GuideChecks } from "@vern/fwmd";
import type { GuideChecksReply } from "./protocol.ts";

/** Checks of another working copy or revision would mark the wrong blocks, so they are not shown. */
export function checksForRevision(
  reply: GuideChecksReply | undefined,
  shown: { revision: number; uri: string },
): GuideChecks | undefined {
  return reply?.revision === shown.revision && reply.uri === shown.uri ? reply.checks : undefined;
}
