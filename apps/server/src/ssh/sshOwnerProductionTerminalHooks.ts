import { randomBytes, randomUUID } from "node:crypto";
import * as Net from "node:net";

import { RemoteAgentPtyAgentStatus } from "../remote-agent/remoteAgentPtyClient.agentStatus.ts";
import type { NativeDirectSshHookPane } from "../terminal-host/localTerminalHost.directSsh.owner.port.ts";
import type { PtyAgentHookFile, PtyAgentStatus } from "../terminal/Services/PTY.ts";
import {
  isTerminalHookEnvFile,
  type TerminalHookRelayState,
} from "./sshOwnerClient.codec.terminalHookRelay.ts";
import {
  makeRelayLineChannel,
  type RelayLineChannel,
} from "./sshOwnerProductionTerminalHooks.channel.ts";
import { recordTerminalHookRelayState } from "./sshOwnerProductionTerminalHooks.state.ts";
import type { DirectSshHookPolicy } from "./sshOwnerProductionTerminalHooks.policy.ts";

/**
 * Direct SSH terminal hooks over the owner's relay lease.
 *
 * One relay per target runs the managed agent's `--terminal-hook-relay` on the host. A pane
 * registers its hook files and gets an owner-only env file path for its login wrapper; the
 * relay then streams reduced status for that pane. Nothing here carries a credential: the env
 * file is written on the host and only its path crosses the owner. The relay closes when its
 * last pane is released. Any failure leaves the pane without hooks, never without a terminal.
 *
 * @module sshOwnerProductionTerminalHooks
 */

export const TERMINAL_HOOK_RELAY_VERSION = 1;

/** The owner operations the relay needs, run against the live owner of one exact target. */
export interface TerminalHookRelayOwner {
  openTerminalHookRelay(lease: Uint8Array): Promise<TerminalHookRelayState>;
  terminalHookRelayStatus(lease: Uint8Array): Promise<TerminalHookRelayState>;
  closeTerminalHookRelay(lease: Uint8Array): Promise<TerminalHookRelayState>;
}

export type WithRelayOwner = <A>(
  targetId: string,
  use: (owner: TerminalHookRelayOwner) => Promise<A>,
) => Promise<A>;

/** The last release of a target's panes closes its relay. */
export type DirectSshHookPane = NativeDirectSshHookPane;

type Json = Record<string, unknown>;

interface Relay {
  readonly channel: RelayLineChannel;
  readonly panes: Map<string, RemoteAgentPtyAgentStatus>;
  readonly close: () => void;
}

function statusOf(value: Record<string, unknown>): PtyAgentStatus | undefined {
  const { launch, revision, state, completedTurn, provider } = value;
  if (
    !Number.isSafeInteger(launch) ||
    !Number.isSafeInteger(revision) ||
    !Number.isSafeInteger(completedTurn) ||
    typeof state !== "string" ||
    typeof provider !== "string"
  )
    return undefined;
  return {
    launch: launch as number,
    revision: revision as number,
    state,
    completedTurn: completedTurn as number,
    provider,
  };
}

function hookFilesJson(files: ReadonlyArray<PtyAgentHookFile>) {
  return files.map((file) => ({
    path: file.relativePath,
    content: Buffer.from(file.content).toString("utf8"),
    executable: file.executable,
  }));
}

export function makeDirectSshHookRelays(
  withOwner: WithRelayOwner,
  connect: (path: string) => Net.Socket = (path) => Net.createConnection(path),
  policy?: DirectSshHookPolicy,
) {
  const relays = new Map<string, Promise<Relay | undefined>>();
  const settled = new Map<string, Relay>();

  /** The next pane on this target opens a fresh relay. */
  const forget = (targetId: string, relay: Relay) => {
    if (settled.get(targetId) !== relay) return;
    settled.delete(targetId);
    relays.delete(targetId);
  };

  const open = async (
    targetId: string,
    observation?: NonNullable<ReturnType<DirectSshHookPolicy["observe"]>>,
  ): Promise<Relay | undefined> => {
    const lease = randomBytes(32);
    const state = await withOwner(targetId, (owner) => owner.openTerminalHookRelay(lease)).catch(
      (cause: unknown) => {
        recordTerminalHookRelayState(targetId, "unavailable");
        throw cause;
      },
    );
    const closeLease = () =>
      void withOwner(targetId, (owner) => owner.closeTerminalHookRelay(lease)).catch(() => {});
    if (observation?.signal.aborted) {
      closeLease();
      return undefined;
    }
    if (state.phase !== "listening") {
      recordTerminalHookRelayState(targetId, "unavailable");
      closeLease();
      return undefined;
    }
    let active = false;
    let retiring = false;
    const relay: Relay = {
      panes: new Map(),
      channel: makeRelayLineChannel(connect(state.socketPath), {
        onEvent: (event) => {
          const status = statusOf(event);
          if (typeof event.id === "string" && status) relay.panes.get(event.id)?.emit(status);
        },
        onClose: () => {
          observation?.signal.removeEventListener("abort", relay.close);
          observation?.release();
          forget(targetId, relay);
          if (active) recordTerminalHookRelayState(targetId, retiring ? "idle" : "lost");
          // A lost relay is not a finished turn: every live pane degrades to unknown.
          for (const pane of relay.panes.values()) pane.lost();
          relay.panes.clear();
          closeLease();
        },
      }),
      close: () => {
        retiring = true;
        relay.channel.close();
      },
    };
    observation?.signal.addEventListener("abort", relay.close, { once: true });
    const hello = await relay.channel
      .request({ op: "hello", version: TERMINAL_HOOK_RELAY_VERSION })
      .catch(() => undefined);
    if (observation?.signal.aborted) return undefined;
    if (hello?.op !== "hello" || hello.version !== TERMINAL_HOOK_RELAY_VERSION) {
      relay.close();
      recordTerminalHookRelayState(targetId, await refusal(targetId, lease, hello));
      return undefined;
    }
    active = true;
    recordTerminalHookRelayState(targetId, "active");
    settled.set(targetId, relay);
    return relay;
  };

  /** Why a relay that started did not answer hello; an older agent replies with its version. */
  const refusal = async (targetId: string, lease: Uint8Array, hello: Json | undefined) => {
    if (hello?.op === "hello") return "update-required" as const;
    const status = await withOwner(targetId, (owner) => owner.terminalHookRelayStatus(lease)).catch(
      () => undefined,
    );
    if (status?.phase !== "exited") return "unavailable" as const;
    // Exit 12: the owner's fixed script found no managed agent; an older agent rejects the flag.
    return status.exitCode === 12 ? ("not-installed" as const) : ("update-required" as const);
  };

  const relayFor = (targetId: string) => {
    const existing = relays.get(targetId);
    if (existing) return existing;
    const observation = policy?.observe(targetId);
    if (policy && !observation) return Promise.resolve(undefined);
    const opening = open(targetId, observation).catch(() => undefined);
    relays.set(targetId, opening);
    void opening.then((relay) => {
      if (!relay) {
        observation?.release();
        if (relays.get(targetId) === opening) relays.delete(targetId);
      }
    });
    return opening;
  };

  /** Registers one pane's hooks with the target's relay; `undefined` leaves hooks off. */
  const register = async (
    targetId: string,
    files: ReadonlyArray<PtyAgentHookFile>,
  ): Promise<DirectSshHookPane | undefined> => {
    const relay = await relayFor(targetId);
    if (!relay || settled.get(targetId) !== relay) return undefined;
    const id = randomUUID();
    const pane = new RemoteAgentPtyAgentStatus();
    relay.panes.set(id, pane);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      relay.panes.delete(id);
      void relay.channel.request({ op: "release", id }).catch(() => {});
      if (relay.panes.size === 0) {
        forget(targetId, relay);
        relay.close();
      }
    };
    const reply = await relay.channel
      .request({ op: "pane", id, files: hookFilesJson(files) })
      .catch(() => undefined);
    const envFile = reply?.op === "pane" && reply.id === id ? reply.envFile : undefined;
    if (
      settled.get(targetId) !== relay ||
      typeof envFile !== "string" ||
      !isTerminalHookEnvFile(envFile)
    ) {
      release();
      return undefined;
    }
    return {
      envFile,
      onStatus: (listener) => (released ? () => undefined : pane.on(listener)),
      release,
    };
  };

  return { register };
}
