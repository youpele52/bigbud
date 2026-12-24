/**
 * Thread deletion for Antigravity (plan Phase 3, "Things v1 handles" item 2): removes the
 * deleted thread's native session files from bigbud's private profile, and nothing else.
 *
 * @module AntigravityAdapter.nativeSession
 */
import type { ThreadId } from "@bigbud/contracts";
import { Effect } from "effect";

import { removeAntigravitySessionFiles } from "../../acp/AntigravitySessionFiles.ts";
import { parseAntigravityResume, type AntigravitySessionContext } from "./Adapter.helpers.ts";

export const deleteAntigravityNativeSession = Effect.fn("deleteAntigravityNativeSession")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessions: ReadonlyMap<ThreadId, AntigravitySessionContext>;
    readonly threadId: ThreadId;
    readonly resumeCursor: unknown;
  }) {
    const sessionId = parseAntigravityResume(input.resumeCursor)?.sessionId;
    if (sessionId === undefined) return;
    // agy may still write to the files while its process runs; deletion runs after the stop.
    const live = input.sessions.get(input.threadId);
    if (live !== undefined && !live.stopped) {
      yield* Effect.logWarning("Antigravity session is still running; its files were kept.", {
        threadId: input.threadId,
      });
      return;
    }
    yield* removeAntigravitySessionFiles({ profileDirectory: input.profileDirectory, sessionId });
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not remove the Antigravity session files.", { cause }),
  ),
);
