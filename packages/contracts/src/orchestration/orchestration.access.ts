/**
 * Child-thread access following (child-access-follows-parent plan).
 *
 * A child thread's access level follows its parent's until the user changes the
 * child's access by hand. `accessSource` on the access events records which of the
 * two set it; the server derives it from the command, never from client input.
 *
 * @module orchestration.access
 */
import { Schema } from "effect";

import { CommandId, IsoDateTime, ThreadId } from "../core/baseSchemas";

/** `user`: changed by hand in the child, which stops following. `parent`: synced from it. */
export const ThreadAccessSource = Schema.Literals(["user", "parent"]);
export type ThreadAccessSource = typeof ThreadAccessSource.Type;

/** Command ID prefix of server commands that copy a parent's access into a child. */
export const THREAD_ACCESS_SYNC_COMMAND_PREFIX = "server:access-sync:";

/** Re-links a child to its parent's access and syncs it immediately. */
export const ThreadAccessFollowParentCommand = Schema.Struct({
  type: Schema.Literal("thread.access.follow-parent"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});
export type ThreadAccessFollowParentCommand = typeof ThreadAccessFollowParentCommand.Type;
