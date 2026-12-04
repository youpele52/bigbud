import { Effect, Option } from "effect";
import * as Semaphore from "effect/Semaphore";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteAgentOwner } from "../../remote-agent/remoteAgentOwners.ts";
import type { SessionApiContext } from "./Manager.session.types.ts";
import { toSessionKey } from "./Manager.shell";

const runtime = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("./Manager.cwd", () => ({
  makeResolveTerminalFolder: () => () => Effect.succeed({ cwd: "/workspace" }),
}));
vi.mock("./Manager.shell.direct", () => ({
  assertDirectShellLaunchAvailable: () => Effect.void,
  preflightDirectShellLaunch: () => Effect.void,
}));
vi.mock("./Manager.session.open.launch.ts", () => ({
  resolveTerminalOpenShellProfile: () => Effect.succeed(null),
}));
vi.mock("./Manager.hostLimit.ts", () => ({
  resolveTerminalEvictLifecycle: () => Effect.succeed(undefined),
}));
vi.mock("./OwnedPtyRuntime.resolve.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./OwnedPtyRuntime.resolve.ts")>();
  return { ...actual, sessionOwnedPtyRuntime: () => runtime.value };
});

import { makeTerminalOpen } from "./Manager.session.open.ts";

const threadId = "unsafe-reattach-thread";
const originalTerminalId = "terminal-old";
const target = "ssh:host=recovery&transport=direct-ssh";
const originalOwnerKey = `terminal:${JSON.stringify([threadId, originalTerminalId])}`;
const oldOwner = {
  ownerKey: originalOwnerKey,
  target,
  connectionId: `ssh-owner:${"a".repeat(64)}`,
  runtime: {
    generation: "owner",
    version: "1",
    sha256: "b".repeat(64),
    buildDigest: "b".repeat(64),
    targetTriple: "aarch64-unknown-linux-musl",
    origin: "legacy-external",
    binaryPath: "/owner",
    statePath: "/state",
    socketPath: "/state/socket",
    logPath: "/state/log",
  },
  epoch: "c".repeat(64),
  resourceId: "d".repeat(64),
  reservationId: "e".repeat(64),
  digest: "f".repeat(64),
  terminalCwd: "/workspace",
  state: "may-have-been-sent",
  outputSequence: 0,
  nextInputSequence: 1,
  inputAcknowledged: 0,
} as unknown as RemoteAgentOwner;

function fixture() {
  const sessions = new Map<string, any>();
  const routes = new Map<string, RemoteAgentOwner>([[originalOwnerKey, oldOwner]]);
  const owners = { get: async (key: string) => routes.get(key) };
  runtime.value = {
    targetId: target,
    nativeSshProduction: true,
    localSshClient: {},
    owners: () => owners,
  };
  const starts: any[] = [];
  const lock = Effect.runSync(Semaphore.make(1));
  const withThreadLock: SessionApiContext["withThreadLock"] = (_, operation) =>
    lock.withPermit(operation);
  const context = {
    withThreadLock,
    getSession: (id: string, terminalId: string) =>
      Effect.succeed(
        sessions.has(toSessionKey(id, terminalId))
          ? Option.some(sessions.get(toSessionKey(id, terminalId)))
          : Option.none(),
      ),
    modifyManagerState: (update: any) =>
      Effect.sync(() => {
        const [, next] = update({ sessions: new Map(sessions) });
        sessions.clear();
        for (const [key, value] of next.sessions) sessions.set(key, value);
        return undefined;
      }),
    startSession: (session: any, input: any) =>
      Effect.sync(() => {
        starts.push({ session, input });
        if (session.terminalId === originalTerminalId) {
          session.status = "error";
          session.unsafeSshTerminalReattach = "lease-not-owned";
          session.remoteOwnerRecoveryRequired = true;
          return;
        }
        session.status = "running";
        session.pid = 81;
        session.process = { pid: 81 };
        sessions.set(toSessionKey(threadId, session.terminalId), session);
        routes.set(`terminal:${JSON.stringify([threadId, session.terminalId])}`, {
          ...oldOwner,
          ownerKey: `terminal:${JSON.stringify([threadId, session.terminalId])}`,
          resourceId: "replacement-lease",
          reservationId: "replacement-reservation",
          replacementFor: session.terminalReplacement,
        } as RemoteAgentOwner);
      }),
    snapshot: (session: any) => ({
      threadId: session.threadId,
      terminalId: session.terminalId,
      executionTargetId: session.executionTargetId,
      cwd: session.cwd,
      status: session.status,
      pid: session.pid,
      recoveryReplacement: session.recoveryReplacement,
    }),
    assertValidCwd: () => Effect.void,
    hostClosed: { find: () => undefined },
    acquireWorktreeLease: () => Effect.void,
    markWorktreeLeaseStarted: () => Effect.void,
    flushPtyOutput: () => Effect.void,
    flushPersist: () => Effect.void,
    evictInactiveSessionsIfNeeded: () => Effect.void,
    historyExists: () => Effect.succeed(true),
    readHistory: () => Effect.succeed("old-history"),
    publishEvent: () => Effect.void,
  } as unknown as SessionApiContext;
  return { open: makeTerminalOpen(context), starts, routes };
}

describe("terminal open after typed unsafe SSH reattach", () => {
  beforeEach(() => {
    runtime.value = undefined;
  });

  it("returns and links one fresh terminal pane while preserving the original route", async () => {
    const f = fixture();
    const original = { ...oldOwner };
    const reconnect = () =>
      Effect.runPromise(
        f.open(
          {
            threadId,
            terminalId: originalTerminalId,
            executionTargetId: target,
            cwd: "/workspace",
            cols: 80,
            rows: 24,
          } as never,
          oldOwner.resourceId,
        ),
      );
    const [response, repeated] = await Promise.all([reconnect(), reconnect()]);
    const replacementId = response.terminalId;
    expect(repeated.terminalId).toBe(replacementId);
    expect(f.starts.filter(({ session }) => session.terminalId === replacementId)).toHaveLength(1);
    expect(replacementId).not.toBe(originalTerminalId);
    expect(response).toMatchObject({
      recoveryReplacement: { originalTerminalId, reason: "unsafe-reattach" },
      status: "running",
      pid: 81,
    });
    expect(f.starts).toHaveLength(2);
    expect(f.starts[1]?.input).toMatchObject({
      shellProfileLaunch: null,
      terminalId: replacementId,
    });
    expect(f.routes.get(originalOwnerKey)).toEqual(original);
    expect(
      f.routes.get(`terminal:${JSON.stringify([threadId, replacementId])}`)?.replacementFor,
    ).toMatchObject({ originalResourceId: oldOwner.resourceId, originalTerminalId });
  });
});
