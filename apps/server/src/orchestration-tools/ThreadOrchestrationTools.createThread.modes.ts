/**
 * The modes a `create_thread` child starts with (child-access-follows-parent plan): the
 * parent's access and the child provider's default Chat/Plan mode. `thread.create` and the
 * first `thread.turn.start` (or a held first message) carry the same values.
 *
 * @module ThreadOrchestrationTools.createThread.modes
 */
import type { OrchestrationThread } from "@bigbud/contracts";
import { Effect } from "effect";

import { currentAccessGroups } from "../orchestration/threadAccess.groups.ts";
import { newChildThreadModes, threadAccessState } from "../orchestration/threadAccess.logic.ts";

export type DelegatedChildModes = ReturnType<typeof newChildThreadModes>;

export const delegatedChildModes = Effect.fn("delegatedChildModes")(function* (
  parent: OrchestrationThread,
  childProvider: string,
) {
  return newChildThreadModes({
    // The parent's confirmed access, as the sync reactor copies it; never a pending request.
    parent: threadAccessState(parent),
    childProvider,
    groups: yield* currentAccessGroups(childProvider),
  });
});
