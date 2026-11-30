import { constants } from "node:os";
import { finished } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

import {
  REMOTE_AGENT_PROXY_CLOSE_TIMEOUT_MS,
  type RemoteAgentProxyLease,
  type RemoteAgentProxyPipes,
} from "../remote-agent/remoteAgentConnection.owner.ts";
import {
  validateSshOwnerAgentCloseTimeout,
  type SshOwnerClientAgentFixture,
  type SshOwnerAgentProxyOperation,
  type SshOwnerAgentProxyStatus,
} from "./sshOwnerClient.codec.agentProxy.ts";
import { invalid, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

const STATUS_INTERVAL_MS = 1_000;

export interface SshOwnerClientAgentProxyInput extends SshOwnerClientAgentFixture {
  readonly executionTargetId: string;
}

interface AgentChannels {
  readonly pipes: RemoteAgentProxyPipes;
  readonly dispose: () => void;
}

type Execute = (
  operation: SshOwnerAgentProxyOperation,
  beforeDispatch?: () => void,
) => Promise<SshOwnerAgentProxyStatus | undefined>;

export function makeSshOwnerAgentProxyClient(
  targetId: string,
  fixture: SshOwnerClientAgentFixture | undefined,
  takeChannels: () => AgentChannels,
  execute: Execute,
) {
  return makeSshOwnerDuplexClient<SshOwnerClientAgentProxyInput>(
    targetId,
    (input) =>
      fixture && input.binaryPath === fixture.binaryPath && input.sha256 === fixture.sha256
        ? { kind: "openSshOwnerAgentProxy", ...fixture }
        : undefined,
    takeChannels,
    execute,
  );
}

type SshOwnerDuplexOpen = Extract<
  SshOwnerAgentProxyOperation,
  {
    kind:
      | "openSshOwnerAgentProxy"
      | "openSshOwnerClientRelay"
      | "openSshOwnerCodex"
      | "openSshOwnerPi"
      | "openSshOwnerGitAdvertisement";
  }
>;

export function makeSshOwnerDuplexClient<Input extends { readonly executionTargetId: string }>(
  targetId: string,
  select: (input: Input) => SshOwnerDuplexOpen | undefined,
  takeChannels: () => AgentChannels,
  execute: Execute,
) {
  let consumed = false;
  return async function open(input: Input, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (input.executionTargetId !== targetId) throw new SshOwnerClientOwnerError("invalidOperands");
    const operation = select(input);
    if (!operation || consumed) throw new SshOwnerClientOwnerError("operationDenied");
    let channels: AgentChannels | undefined;
    try {
      const opened = await execute(operation, () => {
        signal?.throwIfAborted();
        channels = takeChannels();
        // Dispatch can consume the inherited descriptors even if its reply is lost.
        consumed = true;
      });
      if (!opened || !channels) return invalid();
      const lease = makeLease(
        channels.pipes,
        opened,
        execute,
        operation.kind === "openSshOwnerClientRelay",
      );
      if (signal?.aborted) {
        try {
          await lease.close({ mode: "terminate", timeoutMs: REMOTE_AGENT_PROXY_CLOSE_TIMEOUT_MS });
        } catch (cleanup) {
          throw unconfirmedAcquisitionCleanup(signal.reason, cleanup);
        }
        signal.throwIfAborted();
      }
      return lease;
    } catch (error) {
      channels?.dispose();
      throw error;
    }
  };
}

function unconfirmedAcquisitionCleanup(abort: unknown, cleanup: unknown) {
  return new AggregateError(
    [abort, cleanup],
    "Proof agent acquisition cleanup was not confirmed.",
    {
      cause: abort,
    },
  );
}

export type SshOwnerClientDuplexLease = RemoteAgentProxyLease & {
  readonly reap: RemoteAgentProxyLease["exit"];
};

function makeLease(
  pipes: RemoteAgentProxyPipes,
  opened: SshOwnerAgentProxyStatus,
  execute: Execute,
  retainReapAfterPipeFailure: boolean,
): SshOwnerClientDuplexLease {
  const { lease, pid } = opened;
  const status = Promise.withResolvers<SshOwnerAgentProxyStatus>();
  const polling = new AbortController();
  let confirmed = false;
  let closing = false;
  let closeAttempt: Promise<void> | undefined;
  const confirm = (result: SshOwnerAgentProxyStatus) => {
    confirmed = true;
    polling.abort();
    pipes.stdin.destroy();
    status.resolve(result);
  };
  const poll = async () => {
    while (!polling.signal.aborted) {
      if (!closing) {
        const result = await execute({ kind: "proofAgentProxyStatus", lease, pid });
        if (result?.closed) {
          confirm(result);
          return;
        }
      }
      await delay(STATUS_INTERVAL_MS, undefined, { signal: polling.signal, ref: false });
    }
  };
  const drained = Promise.all([
    finished(pipes.stdout, { readable: true, writable: false, cleanup: true }),
    finished(pipes.stderr, { readable: true, writable: false, cleanup: true }),
  ]);
  const reap = status.promise.then(sshOwnerExit).finally(() => polling.abort());
  const exit = Promise.all([reap, drained]).then(([result]) => result);
  // A transport failure before the caller attaches its exit observer is still
  // observable on `exit`; it must not become an unhandled rejection.
  void exit.catch(() => {});
  if (opened.closed) confirm(opened);
  else
    // The native owner drops its copies of the raw descriptors on launch. Do
    // not spend grants polling a live stream; check after the caller drains it.
    void drained
      .then(poll, (error: unknown) => (retainReapAfterPipeFailure ? poll() : Promise.reject(error)))
      .catch((error: unknown) => {
        if (!polling.signal.aborted) status.reject(error);
      });

  return {
    pipes,
    exit,
    reap,
    async close({ mode, timeoutMs }) {
      validateSshOwnerAgentCloseTimeout(timeoutMs);
      if (mode !== "graceful" && mode !== "terminate")
        throw new SshOwnerClientOwnerError("invalidOperands");
      if (confirmed) return;
      // First close wins. Do not send a second close after an ambiguous reply.
      closeAttempt ??= (async () => {
        closing = true;
        try {
          const result = await execute(
            {
              kind: "closeSshOwnerAgentProxy",
              lease,
              pid,
              terminate: mode === "terminate",
              timeoutMs,
            },
            () => {
              if (mode === "graceful") pipes.stdin.end();
            },
          );
          if (!result?.closed) throw new SshOwnerClientOwnerError("outcomeUnknown");
          confirm(result);
        } finally {
          closing = false;
        }
      })();
      return closeAttempt;
    },
  };
}

function sshOwnerExit({ code, signal }: SshOwnerAgentProxyStatus) {
  if (code !== undefined) return { code, signal: null };
  const name = Object.entries(constants.signals).find(([, number]) => number === signal)?.[0];
  if (name) return { code: null, signal: name };
  throw new SshOwnerClientOwnerError("outcomeUnknown");
}
