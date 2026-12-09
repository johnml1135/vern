import type { GuideChecks } from "@vern/fwmd";
import type { GuideChecksReply, GuideQueriesReply, GuideQueryResult } from "./protocol.ts";

/** Checks of another working copy or revision would mark the wrong blocks, so they are not shown. */
export function checksForRevision(
  reply: GuideChecksReply | undefined,
  shown: { revision: number; uri: string },
): GuideChecks | undefined {
  return reply?.revision === shown.revision && reply.uri === shown.uri ? reply.checks : undefined;
}

/** Query results of another working copy or revision would sit under the wrong blocks, so they are not shown. */
export function queriesForRevision(
  reply: GuideQueriesReply | undefined,
  shown: { revision: number; uri: string },
): GuideQueryResult[] | undefined {
  return reply?.revision === shown.revision && reply.uri === shown.uri ? reply.queries : undefined;
}
