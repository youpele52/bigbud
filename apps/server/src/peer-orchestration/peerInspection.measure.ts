import { posix } from "node:path";
import { Effect } from "effect";
import type { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";

// A size request does not acquire a readable lease or ask for a content hash.
// A pre-measurement owner must refuse, never emulate this with a file read.
export const measurePeerFile = Effect.fn("measurePeerFile")(function* (
  destination: WorkspaceDestination,
  live: { connection: RemoteAgentConnection; agentEpoch: string; current: () => boolean },
  signal: AbortSignal,
) {
  const { owner, rootIdentity, leafIdentity, canonicalRoot, suffix } = destination;
  if (
    !leafIdentity ||
    owner.platform === "win32" ||
    destination.scope !== "file" ||
    suffix.length !== 1
  )
    return yield* Effect.fail("unavailable" as const);
  const current = () => !signal.aborted && live.current();
  return yield* workspaceRemoteMetadata.measure(
    {
      connection: live.connection,
      agentEpoch: live.agentEpoch,
      connectionId: live.agentEpoch,
      platform: owner.platform,
      current,
      check: () => (current() ? Effect.succeed(undefined) : Effect.fail("untrusted" as const)),
    },
    {
      owner,
      scope: "file",
      path: posix.join(canonicalRoot, ...suffix),
      rootIdentity,
      leafIdentity,
    },
  );
});
