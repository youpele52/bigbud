import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import {
  REMOTE_AGENT_TRANSFER_CAPABILITY,
  type RemoteAgentTransferFrame,
} from "../remote-agent/remoteAgentProtocol.transfer.ts";
import type { RemoteAgentFrame, RemoteAgentHello } from "../remote-agent/remoteAgentProtocol.ts";
import { resolveLocalWorkspaceWatchAgentBinary } from "../remote-agent/localWorkspaceWatchAgent.binary.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import type { TransferRelayLane } from "./transferRelay.ts";

export class TransferLaneUnavailableError extends Error {
  readonly _tag = "TransferLaneUnavailableError";
}

export interface TransferAgentLane extends TransferRelayLane {
  readonly hello: RemoteAgentHello;
  readonly request: (
    frame: RemoteAgentFrame,
    matches: (response: RemoteAgentFrame) => boolean,
    signal?: AbortSignal,
  ) => Promise<RemoteAgentFrame>;
  readonly close: () => Promise<void>;
}

export async function openLocalTransferLane(
  binaryPath = resolveLocalWorkspaceWatchAgentBinary(),
): Promise<TransferAgentLane> {
  const connection = RemoteAgentConnection.local({ binaryPath, args: ["--ephemeral"] });
  try {
    const hello = await connection.handshake();
    requireTransferCapability(hello);
    return agentLane(connection, hello);
  } catch (cause) {
    await connection.gracefulClose().catch(() => undefined);
    throw cause;
  }
}

export async function openRemoteTransferLane(
  opener: RemoteAgentTransferProxyShape,
  executionTargetId: string,
): Promise<TransferAgentLane> {
  const lease = await opener.openDedicated(executionTargetId);
  try {
    requireTransferCapability(lease.hello);
    return agentLane(lease.connection, lease.hello, lease.close);
  } catch (cause) {
    await lease.close().catch(() => undefined);
    throw cause;
  }
}

function requireTransferCapability(hello: RemoteAgentHello): void {
  const capability = hello.capabilities.find(
    (candidate) => candidate.name === REMOTE_AGENT_TRANSFER_CAPABILITY,
  );
  if (capability?.major !== 1) {
    throw new TransferLaneUnavailableError(
      `Remote agent does not advertise ${REMOTE_AGENT_TRANSFER_CAPABILITY} 1.0.`,
    );
  }
}

function agentLane(
  connection: RemoteAgentConnection,
  hello: RemoteAgentHello,
  close: () => Promise<void> = () => connection.gracefulClose(),
): TransferAgentLane {
  return {
    hello,
    incoming: {
      [Symbol.asyncIterator]() {
        const controller = new AbortController();
        let returned = false;
        return {
          async next(): Promise<IteratorResult<RemoteAgentTransferFrame>> {
            if (returned) return { done: true, value: undefined };
            try {
              const frame = await connection.nextFrame(undefined, controller.signal);
              if (!isTransferFrame(frame)) {
                throw new TransferLaneUnavailableError(
                  `Unexpected ${frame.type} frame on a dedicated transfer lane.`,
                );
              }
              return { done: false, value: frame };
            } catch (error) {
              if (controller.signal.aborted) return { done: true, value: undefined };
              throw error;
            }
          },
          async return(): Promise<IteratorResult<RemoteAgentTransferFrame>> {
            returned = true;
            controller.abort();
            return { done: true, value: undefined };
          },
        };
      },
    },
    send: (frame) => connection.send(frame),
    request: (frame, matches, signal) => connection.request(frame, matches, signal),
    close,
  };
}

function isTransferFrame(frame: RemoteAgentFrame): frame is RemoteAgentTransferFrame {
  return frame.type.startsWith("transfer");
}
