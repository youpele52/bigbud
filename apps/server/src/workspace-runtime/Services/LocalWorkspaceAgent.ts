/**
 * The one local `bigbud-remote-agent --ephemeral` process the server runs for local workspaces.
 * Watch and search share it, so search never spawns a second agent.
 */
import { Context } from "effect";

import type { RemoteAgentConnection } from "../../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";

export interface LocalWorkspaceAgentShape {
  /** Negotiated incarnation, absent between connections. Reading it never starts a child. */
  readonly agentEpoch?: string | undefined;
  /** The live connection; the agent starts lazily and restarts with backoff after a crash. */
  readonly getConnection: () => Promise<RemoteAgentConnection>;
  readonly getWorkspaceClient: () => Promise<RemoteAgentWorkspaceClient>;
}

export class LocalWorkspaceAgent extends Context.Service<
  LocalWorkspaceAgent,
  LocalWorkspaceAgentShape
>()("bigbud/workspace-runtime/Services/LocalWorkspaceAgent") {}
