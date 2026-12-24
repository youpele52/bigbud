import type { AgentInfo } from "@opencode/client";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { v2Request } from "./Client.ts";

export function primaryAgentListings(
  agents: readonly Pick<AgentInfo, "id" | "name" | "description" | "hidden" | "mode">[],
) {
  return agents
    .filter((agent) => !agent.hidden && (agent.mode === "primary" || agent.mode === "all"))
    .map(({ id, name, description }) => ({ id, label: name, description }));
}

/** OpenCode can return an empty list while a new workspace initializes. */
export async function listWorkspaceAgents(
  client: V2RuntimeSession["lease"]["process"]["client"],
  directory: string,
) {
  const read = () =>
    v2Request("agent.list", (signal) => client.agent.list({ location: { directory } }, { signal }));
  let result = await read();
  for (const delay of [200, 500, 1000, 1500]) {
    if (result.data.length) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await read();
  }
  return result;
}

/** switchAgent accepts arbitrary ids. Re-check the actual workspace before mutation. */
export async function selectPrimaryAgent(
  session: V2RuntimeSession,
  agent: string,
  validate: () => void,
) {
  const client = session.lease.process.client;
  const sessionID = session.native.id;
  const agents = await listWorkspaceAgents(client, session.native.location.directory);
  if (!primaryAgentListings(agents.data).some((row) => row.id === agent))
    throw new Error("OpenCode primary agent is unavailable.");
  validate();
  await v2Request("session.switchAgent", (signal) =>
    client.session.switchAgent({ sessionID, agent }, { signal }),
  );
  validate();
  const applied = await v2Request("session.get", (signal) =>
    client.session.get({ sessionID }, { signal }),
  );
  if (applied.agent !== agent) throw new Error("OpenCode did not confirm the requested agent.");
}
