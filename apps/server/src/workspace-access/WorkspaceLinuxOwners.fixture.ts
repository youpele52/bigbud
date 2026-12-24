import { join } from "node:path";
import { Effect } from "effect";
import { expect } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
export const images = process.env.BIGBUD_TEST_SCOPED_LINUX_IMAGES?.split(",");
export const docker = process.env.BIGBUD_TEST_LOCAL_DOCKER;
export const backendId = "backend";
export async function start(image: string, id: string): Promise<WorkspaceReaderConnection> {
  if (!docker || !/^sha256:[0-9a-f]{64}$/u.test(image))
    throw new Error("local fixture image required");
  const connection = RemoteAgentConnection.local({
    binaryPath: docker,
    args: [
      "--host",
      "unix:///var/run/docker.sock",
      "run",
      "--pull=never",
      "--network=none",
      "--rm",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=65534:65534",
      "--tmpfs",
      "/scratch:rw,noexec,nosuid,nodev,uid=65534,gid=65534,mode=0700,size=4m",
      "-i",
      image,
      "/agent",
      "--scoped-workspace",
    ],
  });
  try {
    const { agentEpoch } = await connection.handshake();
    expect(connection.supportsCapability("workspace.scoped-only")).toBe(true);
    const identity = await Effect.runPromise(
      workspaceRemoteMetadata.identity({
        connection,
        agentEpoch,
        connectionId: id,
        current: () => true,
        check: () => Effect.succeed(undefined),
      }),
    );
    expect(identity.accountIdentity).toBe("uid:65534");
    return {
      connection,
      agentEpoch,
      owner: { ...identity, backendId, executionTargetId: id, bindingRevision: 1 },
      transport: "remote-agent",
    };
  } catch (error) {
    await connection.closeConfirmed();
    throw error;
  }
}
export const nativeBinary = process.env.BIGBUD_TEST_AGENT_BINARY;
export const desktop = {
  backendId,
  executionTargetId: "local",
  hostIdentity: "disposable-desktop",
  accountIdentity: `uid:${process.geteuid?.()}`,
  platform: process.platform === "linux" ? ("linux" as const) : ("darwin" as const),
  bindingRevision: 1,
};

export async function startDesktop(root: string): Promise<WorkspaceReaderConnection> {
  if (!nativeBinary) throw new Error("local Rust agent required");
  const connection = RemoteAgentConnection.local({
    binaryPath: nativeBinary,
    env: { HOME: root, PATH: "/usr/bin:/bin", BIGBUD_AGENT_STATE_DIR: join(root, "agent-state") },
  });
  try {
    const { agentEpoch } = await connection.handshake();
    return { connection, agentEpoch, owner: desktop, transport: "local" };
  } catch (error) {
    await connection.closeConfirmed();
    throw error;
  }
}
