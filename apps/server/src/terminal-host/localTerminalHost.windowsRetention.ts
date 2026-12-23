import { randomUUID } from "node:crypto";
import { win32 } from "node:path";
import { assertPrivateWindowsPickerPaths } from "../ssh/sshPicker.loopback.fixture.windows.acl.ts";
import { makeRemoteAgentHostControls } from "../remote-agent/remoteAgentPtyClient.lifecycle.ts";
import { sha256File } from "./localTerminalHost.fs.ts";
import {
  localTerminalHostStagedBinaryPath,
  type LocalTerminalHostPaths,
} from "./localTerminalHost.paths.ts";
import type { LocalTerminalHostRecord } from "./localTerminalHost.registry.ts";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";

/** A proxy authenticates a server running its own image. Derive the old path from the
 * private staging root, never invoke an executable supplied by a registry row. */
export async function retainedWindowsProxy(
  paths: LocalTerminalHostPaths,
  record: LocalTerminalHostRecord,
  check = assertPrivateWindowsPickerPaths,
  hash = sha256File,
) {
  if (!record.buildDigest || !record.binarySha256 || !/^[a-f0-9]{64}$/.test(record.binarySha256))
    throw new Error("Unverified Windows host generation.");
  const path = localTerminalHostStagedBinaryPath(paths, record.buildDigest, "win32");
  if (path !== record.binaryPath) throw new Error("Terminal host runtime path changed.");
  await check(paths.root, [paths.hostsFile]);
  await check(win32.dirname(path), [path]);
  if ((await hash(path)) !== record.binarySha256)
    throw new Error("Retained terminal host image changed.");
  return path;
}

/** Explicit 'Close them' only. Never signal a PID, even after a successful probe. */
export async function closeWindowsGeneration(
  record: LocalTerminalHostRecord,
  connection: RemoteAgentConnection,
) {
  const signal = AbortSignal.timeout(15000);
  const abort = () => connection.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const hello = await connection.handshake();
    if (
      record.state !== "draining" ||
      !record.epoch ||
      !record.pid ||
      !record.pidStartTime ||
      !record.buildDigest ||
      hello.os !== "windows" ||
      hello.agentEpoch !== record.epoch ||
      hello.buildDigest !== record.buildDigest ||
      hello.processId !== record.pid ||
      hello.processStartTimeMs !== record.pidStartTime ||
      !connection.supportsCapability("terminal.local-launch") ||
      !connection.supportsCapability("supervisor.shutdown")
    )
      throw new Error("Windows terminal host identity could not be verified.");
    await makeRemoteAgentHostControls(async () => connection).closeAll(
      { reason: "quit", managedOnly: true },
      signal,
    );
    const requestId = randomUUID();
    const response = await connection.request(
      {
        type: "supervisorShutdownRequest",
        value: {
          requestId,
          expectedAgentEpoch: record.epoch,
          expectedBuildDigest: record.buildDigest,
        },
      },
      (frame) => frame.type === "supervisorShutdownResponse" && frame.value.requestId === requestId,
      signal,
    );
    if (response.type !== "supervisorShutdownResponse" || !response.value.accepted)
      throw new Error("Windows terminal host shutdown unconfirmed.");
  } finally {
    signal.removeEventListener("abort", abort);
    connection.close();
  }
}
