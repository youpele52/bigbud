import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { findWorkspaceAgentTarget } from "../../../../scripts/lib/workspace-agent-target.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import {
  resetSshConnectionStatesForTest,
  subscribeSshConnectionStates,
  tagDescriptorRuntimeId,
} from "./sshConnectionStates.ts";
import {
  markSshTargetsReconnectingAfterOwnerLoss,
  reprobeSshTargetsOnOwner,
} from "./sshConnectionStates.owner.ts";
import { killFixtureOwner, record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  resolveSshOwnerLaunchFacts,
  type SshOwnerTargetDescriptor,
} from "./sshOwnerProductionClient.launch.ts";
import {
  startOrAttachSshOwnerProduction,
  type SshOwnerProductionHandle,
} from "./sshOwnerProductionClient.ts";
import {
  noteSshOwnerProductionLost,
  registerSshOwnerProductionOwner,
  resetSshOwnerProductionOwnerForTest,
} from "./sshOwnerProductionRegistry.ts";
import { makeSshOwnerRespawn } from "./sshOwnerProductionRespawn.ts";
import { setSshOwnerDiagnosticSink } from "./sshOwnerDiagnostics.ts";

/**
 * Phase 7 VM harness: a real `bigbud-ssh-owner --production` on this Mac against disposable
 * sshd on a Linux VM (`key`, `password` and `passphrase` ports, a disposable account), driven
 * through the production consumer paths. The owner is registered and respawned the way
 * `SshOwnerProductionBootLive` does (register, re-probe, loss marking, `makeSshOwnerRespawn`),
 * minus the boot gate. Descriptors are given directly, so no `~/.ssh` is read. Env-gated:
 * BIGBUD_TEST_SSH_OWNER_VM='{"host","user","cwd","keyDir","ctl","stateRoot"}' and
 * BIGBUD_TEST_SSH_OWNER_BIN. `ctl` is a host-side wrapper for the VM control script.
 *
 * @module sshOwnerConnectionStates.vm.fixture
 */
interface VmConfig {
  readonly host: string;
  readonly user: string;
  readonly cwd: string;
  readonly keyDir: string;
  readonly ctl: string;
  readonly stateRoot: string;
}
const raw = process.env.BIGBUD_TEST_SSH_OWNER_VM;
export const vmConfig = raw === undefined ? undefined : (JSON.parse(raw) as VmConfig);
const ownerBin = process.env.BIGBUD_TEST_SSH_OWNER_BIN;
export const vmEnabled =
  vmConfig !== undefined && ownerBin !== undefined && process.platform === "darwin";

/** `key2`: a second, independent key host (the per-host isolation scenarios). */
export type VmMode = "key" | "password" | "passphrase" | "key2";
const PORTS: Record<VmMode, number> = {
  key: 42110,
  password: 42111,
  passphrase: 42112,
  key2: 42113,
};

/** Runs one VM control command (`start`, `stop`, `blackhole on|off`, `count`, `log`, ...). */
export const vm = (...args: string[]) =>
  execFileSync(vmConfig!.ctl, args, { encoding: "utf8" }).trim();

/** sshd's successful authentications so far on one port (from its own log). */
export const vmAuths = (mode: VmMode) => Number(/auths=(\d+)/u.exec(vm("log", mode))?.[1]);

export function vmDescriptor(mode: VmMode): SshOwnerTargetDescriptor {
  const { host, user, keyDir } = vmConfig!;
  const port = PORTS[mode];
  return {
    targetId: `ssh:${new URLSearchParams({ host, port: String(port), user, transport: "direct-ssh", ...(mode === "password" ? { auth: "password" } : {}) })}`,
    kind: "structured",
    host,
    port,
    user,
    authMode: mode === "password" ? "password" : "key",
    identityFile:
      mode === "password"
        ? ""
        : path.join(keyDir, mode === "passphrase" ? "identity_pp" : "identity"),
    knownHostsFile: path.join(keyDir, `known_hosts_${mode}`),
  };
}

export interface StateLog {
  readonly events: Array<{ ms: number; mode: string; phase: string; reason?: string }>;
  readonly phases: (mode: VmMode) => string[];
  readonly stop: () => void;
}

/** Records every published state for the VM targets, value-free (mode, phase, reason). */
export function recordStates(label: string): StateLog {
  const started = Date.now();
  const modeOf = new Map(
    (Object.keys(PORTS) as VmMode[]).map((mode) => [vmDescriptor(mode).targetId, mode]),
  );
  const events: StateLog["events"] = [];
  const stop = subscribeSshConnectionStates((event) => {
    const mode = modeOf.get(event.executionTargetId) ?? "other";
    const entry = {
      ms: Date.now() - started,
      mode,
      phase: event.phase,
      ...(event.reason === undefined ? {} : { reason: event.reason }),
    };
    events.push(entry);
    void record({ kind: "state", scenario: label, ...entry, attempt: event.attempt });
  });
  return {
    events,
    phases: (mode) => events.filter((event) => event.mode === mode).map((event) => event.phase),
    stop,
  };
}

export interface VmOwner {
  /** Kills the current owner (this process's own child, by PID) and returns its PID. */
  readonly kill: () => number;
  readonly losses: () => number;
  readonly opens: () => number;
  /** Debug owners only: the next terminal start ends `outcomeUnknown`, its child left running. */
  readonly faultTerminalStart: () => Promise<void>;
}

/** A production owner registered like the boot layer does, with respawn after loss. */
export async function withVmOwner<A>(run: (owner: VmOwner) => Promise<A>): Promise<A> {
  const root = await mkdtemp(path.join(vmConfig!.stateRoot, "o"));
  const stateDirectory = path.join(root, "state");
  await mkdir(stateDirectory, { mode: 0o700 });
  const facts = resolveSshOwnerLaunchFacts({
    stateDirectory,
    opencodeV2Service: { binaryPath: "/unused" },
  });
  const runtime = ManagedRuntime.make(
    makeSqlitePersistenceLive(path.join(root, "state.sqlite"), { worker: false }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  );
  const artifact = {
    profile: "desktop-dev" as const,
    path: ownerBin!,
    target: findWorkspaceAgentTarget(process.platform, process.arch)!,
    evidence: "header" as const,
  };
  const descriptors = new Map(
    (Object.keys(PORTS) as VmMode[]).map((mode) => [vmDescriptor(mode).targetId, mode]),
  );
  const descriptorFor = async (targetId: string) => {
    const mode = descriptors.get(targetId);
    if (!mode) throw new Error("unknown VM target");
    return tagDescriptorRuntimeId({ ...vmDescriptor(mode) }, targetId);
  };
  const start = () =>
    runtime.runPromise(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        startOrAttachSshOwnerProduction({ artifact, facts, sql }),
      ),
    );
  let current: SshOwnerProductionHandle | undefined;
  let unregister: () => void = noop;
  let losses = 0;
  let opens = 0;
  let disposed = false;
  const register = (handle: SshOwnerProductionHandle) => {
    current = handle;
    opens += 1;
    unregister = registerSshOwnerProductionOwner({ handle, descriptorFor });
    void reprobeSshTargetsOnOwner(handle, descriptorFor);
    handle.onDeath(() => {
      if (disposed) return;
      losses += 1;
      noteSshOwnerProductionLost();
      markSshTargetsReconnectingAfterOwnerLoss();
      unregister();
      void record({ kind: "owner-lost", losses });
      respawn.lost();
    });
  };
  const respawn = makeSshOwnerRespawn({
    boot: () =>
      void start().then(
        (handle) => {
          respawn.opened();
          register(handle);
          void record({ kind: "owner-respawned", opens: opens });
        },
        () => respawn.failed(),
      ),
  });
  // Value-free owner diagnostics (classified stderr, session close, exit), as the boot layer logs.
  const unsink = setSshOwnerDiagnosticSink((diagnostic) => {
    void record({
      kind: "owner-diagnostic",
      diagnostic: diagnostic.kind,
      ...(diagnostic.kind === "sessionClosed" ? { reason: diagnostic.reason } : {}),
      ...(diagnostic.kind === "exited" ? { code: diagnostic.code, signal: diagnostic.signal } : {}),
    });
  });
  try {
    register(await start());
    return await run({
      kill: () => killFixtureOwner(ownerBin!),
      losses: () => losses,
      opens: () => opens,
      faultTerminalStart: () =>
        writeFile(path.join(facts.directory, "fault-terminal-start-outcome-unknown"), "", {
          mode: 0o600,
        }),
    });
  } finally {
    disposed = true;
    respawn.dispose();
    unsink();
    unregister();
    if (current) await runtime.runPromise(current.shutdown()).catch(() => undefined);
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
    resetSshOwnerProductionOwnerForTest();
    resetSshConnectionStatesForTest();
  }
}

const noop = () => {};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
