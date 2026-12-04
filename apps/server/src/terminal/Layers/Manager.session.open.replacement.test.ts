import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { RemoteAgentOwner } from "../../remote-agent/remoteAgentOwners.ts";
import {
  openUnsafeSshTerminalReplacement,
  sshTerminalRecoveryReplacementId,
} from "./Manager.session.open.replacement.ts";
import type { SessionApiContext, TerminalManagerShape } from "./Manager.session.types.ts";

const threadId = "thread-recovery";
const originalTerminalId = "terminal-old";
const target = "ssh:host=recovery&transport=direct-ssh";
const originalOwnerKey = `terminal:${JSON.stringify([threadId, originalTerminalId])}`;
const source = {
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
const request = {
  threadId,
  terminalId: originalTerminalId,
  executionTargetId: target,
  cwd: "/workspace",
  cols: 80,
  rows: 24,
} as Parameters<TerminalManagerShape["open"]>[0];

function fixture(existingReplacement?: RemoteAgentOwner) {
  const sessions = new Map<string, { process?: { pid: number } }>();
  const routes = new Map<string, RemoteAgentOwner>([[originalOwnerKey, source]]);
  if (existingReplacement) {
    routes.set(existingReplacement.ownerKey, existingReplacement);
  }
  const starts: Array<{ session: any; input: any }> = [];
  const owners = {
    get: async (key: string) => routes.get(key),
  };
  const ctx = {
    resolveOwnedRuntime: () =>
      ({ targetId: target, localSshClient: {}, owners: () => owners }) as never,
    getSession: (id: string, terminalId: string) =>
      Effect.succeed(
        sessions.has(`${id}:${terminalId}`)
          ? Option.some(sessions.get(`${id}:${terminalId}`) as never)
          : Option.none(),
      ),
    flushPtyOutput: () => Effect.void,
    flushPersist: () => Effect.void,
    readHistory: () => Effect.succeed("replacement-history"),
    modifyManagerState: (update: (state: any) => readonly [unknown, any]) =>
      Effect.sync(() => {
        const [, next] = update({ sessions: new Map(sessions) });
        sessions.clear();
        for (const [key, value] of next.sessions) sessions.set(key, value);
        return undefined;
      }),
    evictInactiveSessionsIfNeeded: () => Effect.void,
    acquireWorktreeLease: () => Effect.void,
    startSession: (session: any, input: any) =>
      Effect.sync(() => {
        starts.push({ session, input });
        session.status = "running";
        session.pid = 42;
        session.process = { pid: 42 };
        sessions.set(`${threadId}:${session.terminalId}`, session);
        routes.set(`terminal:${JSON.stringify([threadId, session.terminalId])}`, {
          ...source,
          ownerKey: `terminal:${JSON.stringify([threadId, session.terminalId])}`,
          reservationId: "new-reservation",
          resourceId: "new-lease",
          replacementFor: session.terminalReplacement,
        } as RemoteAgentOwner);
      }),
    markWorktreeLeaseStarted: () => Effect.void,
    snapshot: (session: any) => ({
      threadId: session.threadId,
      terminalId: session.terminalId,
      executionTargetId: session.executionTargetId,
      cwd: session.cwd,
      status: session.status,
      pid: session.pid,
      recoveryReplacement: session.recoveryReplacement,
    }),
  } as unknown as SessionApiContext;
  return { ctx, starts, routes };
}

describe("unsafe SSH reattachment replacement", () => {
  it("mints one deterministic distinct pane with no old input or history", async () => {
    const f = fixture();
    const id = sshTerminalRecoveryReplacementId(threadId, originalTerminalId, source);
    expect(id).toBe(sshTerminalRecoveryReplacementId(threadId, originalTerminalId, source));
    expect(id).not.toBe(originalTerminalId);

    const result = await Effect.runPromise(
      openUnsafeSshTerminalReplacement({
        ctx: f.ctx,
        request,
        originalTerminalId,
        source,
        cwd: "/workspace",
        worktreePath: null,
        cols: 80,
        rows: 24,
      }),
    );
    expect(result).toMatchObject({
      terminalId: id,
      recoveryReplacement: { originalTerminalId, reason: "unsafe-reattach" },
    });
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]?.session.history).toBe("");
    expect(f.starts[0]?.input).toMatchObject({
      terminalId: id,
      executionTargetId: target,
      shellProfileLaunch: null,
    });
    expect(f.starts[0]?.input).not.toHaveProperty("args");
    expect(f.routes.get(originalOwnerKey)).toEqual(source);
    expect(
      f.routes.get(`terminal:${JSON.stringify([threadId, id])}`)?.replacementFor,
    ).toMatchObject({
      originalTerminalId,
      originalResourceId: source.resourceId,
    });
  });

  it("does not replace an ambiguous source owner outcome", async () => {
    const f = fixture();
    const result = await Effect.runPromise(
      openUnsafeSshTerminalReplacement({
        ctx: f.ctx,
        request,
        originalTerminalId,
        source: { ...source, state: "outcome-unknown" } as RemoteAgentOwner,
        cwd: "/workspace",
        worktreePath: null,
        cols: 80,
        rows: 24,
      }),
    );
    expect(result).toBeUndefined();
    expect(f.starts).toHaveLength(0);
  });

  it("reattaches the same durable replacement after a manager restart", async () => {
    const replacementId = sshTerminalRecoveryReplacementId(threadId, originalTerminalId, source);
    const replacementOwner = {
      ...source,
      ownerKey: `terminal:${JSON.stringify([threadId, replacementId])}`,
      resourceId: "new-lease",
      replacementFor: {
        originalThreadId: threadId,
        originalTerminalId,
        originalOwnerKey,
        originalTarget: target,
        originalResourceId: source.resourceId,
        originalReservationId: source.reservationId,
        originalEpoch: source.epoch,
        originalConnectionId: source.connectionId,
      },
    } as RemoteAgentOwner;
    const f = fixture(replacementOwner);
    const result = await Effect.runPromise(
      openUnsafeSshTerminalReplacement({
        ctx: f.ctx,
        request,
        originalTerminalId,
        source,
        cwd: "/workspace",
        worktreePath: null,
        cols: 80,
        rows: 24,
      }),
    );
    expect(result?.terminalId).toBe(replacementId);
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]?.session.remoteOwnerRecoveryRequired).toBe(true);
    expect(f.starts[0]?.session.expectedRemoteResourceId).toBe("new-lease");
  });
});
