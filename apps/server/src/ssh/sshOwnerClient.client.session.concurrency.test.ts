import { setTimeout as delay } from "node:timers/promises";

import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { isUnsentOwnerError } from "./sshOwnerClient.client.session.queue.ts";

/**
 * One production owner session serves every target, terminal poll, Git status, provider
 * bridge and picker request over one pipe. Overlapping callers must wait their turn in
 * order, never fail `operationDenied` (the regression behind failed terminals and threads).
 */
const probe = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  order: [] as string[],
  fail: undefined as ((operation: { kind: string }) => string | undefined) | undefined,
}));

vi.mock("./sshOwnerClient.client.hello.ts", () => ({
  acceptSshOwnerClientHello: () => ({
    ownerEpoch: new Uint8Array(32).fill(7),
    generation: new Uint8Array(),
    multiTarget: true,
    aliasDescriptor: undefined,
    reconciliation: undefined,
  }),
}));

vi.mock("./sshOwnerClient.client.session.exchange.ts", async (importActual) => {
  const actual = await importActual<typeof import("./sshOwnerClient.client.session.exchange.ts")>();
  const outcomes: Record<string, unknown> = {
    listFolders: { kind: "folders", value: { path: "/srv/app", entries: [] } },
    proofWorkspaceReadiness: { kind: "proofWorkspaceReadiness", value: { ready: true } },
    proofWorkspaceGit: { kind: "proofWorkspaceGit", value: { exitCode: 0 } },
    proofTerminalStatus: { kind: "proofTerminal", value: { live: true } },
    connect: { kind: "connection", value: { state: "connected" } },
    listTrustedTargets: { kind: "trustedTargets", value: [] },
  };
  return {
    ...actual,
    createSessionExchange: () => ({
      hydrate: async () => {
        throw new Error("unused");
      },
      run: async (state: { targetId: string } | undefined, operation: SshOwnerClientOperation) => {
        if (!state) throw new SshOwnerClientOwnerError("invalidOperands");
        probe.inFlight += 1;
        probe.maxInFlight = Math.max(probe.maxInFlight, probe.inFlight);
        probe.order.push(`${state.targetId}:${operation.kind}`);
        try {
          await delay(probe.order.length % 3);
          const code = probe.fail?.(operation);
          if (code) throw new SshOwnerClientOwnerError(code as never);
          const outcome = outcomes[operation.kind];
          if (!outcome) throw new SshOwnerClientOwnerError("protocolError");
          return outcome;
        } finally {
          probe.inFlight -= 1;
        }
      },
    }),
  };
});

const { openSshOwnerClientSession } = await import("./sshOwnerClient.client.session.ts");

const descriptor = (targetId: string, extra: Record<string, unknown> = {}) => ({
  targetId,
  kind: "alias" as const,
  host: "example.invalid",
  port: 22,
  user: "dev",
  identityFile: "",
  knownHostsFile: "/tmp/known_hosts",
  ...extra,
});

async function open() {
  const pipe = {
    exchange: vi.fn(async () => {
      throw new Error("the session must not reach the pipe in this test");
    }),
    close: vi.fn(async () => undefined),
    onLost: () => () => {},
  };
  const session = await openSshOwnerClientSession(
    pipe,
    {
      sql: {} as SqlClient.SqlClient,
      major: 1,
      profileBinding: new Uint8Array(32),
    },
    async () => ({ kind: "helloAccepted" }) as never,
  );
  return { session, pipe };
}

/**
 * FIFO per target within each queue lane: terminal status rides the interactive lane ahead
 * of bulk work; `connect` is a repair verb the gate never holds, so it may run ahead.
 */
function byTarget(entries: readonly string[]) {
  const groups: Record<string, string[]> = {};
  for (const entry of entries.filter((item) => !item.endsWith(":connect"))) {
    const lane = entry.endsWith(":proofTerminalStatus") ? "interactive" : "bulk";
    (groups[`${entry.split(":")[0]!}/${lane}`] ??= []).push(entry);
  }
  return groups;
}

beforeEach(() => {
  probe.inFlight = 0;
  probe.maxInFlight = 0;
  probe.order.length = 0;
  probe.fail = undefined;
});

describe("owner session admission under concurrency", () => {
  it("serves git, terminal, provider, picker and owner-wide requests on many targets, in order", async () => {
    const { session } = await open();
    const targets = ["alpha", "beta", "gamma"].map((id) =>
      session.bindTarget(descriptor(id), { signal: undefined }),
    );
    const lease = new Uint8Array(32).fill(1);
    const calls: Array<() => Promise<unknown>> = [];
    // Each target's ready handshake (one dialling read) runs before any of its requests.
    const expected: string[] = targets.map((target) => `${target.targetId}:listFolders`);
    for (let round = 0; round < 40; round++) {
      for (const target of targets) {
        const runtimeId = `ssh:${target.targetId}`;
        const shape = [
          [
            "proofWorkspaceGit",
            () =>
              target.executeSshOwnerWorkspaceGit({
                executionTargetId: runtimeId,
                workspaceRoot: "/srv/app",
                action: "status",
              } as never),
          ],
          ["proofTerminalStatus", () => target.proofTerminalStatus(lease)],
          [
            "proofWorkspaceReadiness",
            () =>
              target.probeSshOwnerWorkspaceReadiness({
                executionTargetId: runtimeId,
                workspaceRoot: "/srv/app",
              } as never),
          ],
          [
            "listFolders",
            () => target.listRemoteFolders({ executionTargetId: target.targetId, path: "/srv" }),
          ],
          ["connect", () => target.connect()],
        ] as const;
        const [kind, call] = shape[round % shape.length]!;
        expected.push(`${target.targetId}:${kind}`);
        calls.push(call);
      }
      if (round % 10 === 0) {
        expected.push(":listTrustedTargets");
        calls.push(() => session.owner.listTrustedTargets!());
      }
    }
    const results = await Promise.allSettled(calls.map((call) => call()));
    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    expect(probe.maxInFlight).toBe(1);
    // FIFO per target (a target's first request probes its connection while the rest of that
    // target waits at its gate; other targets keep using the pipe meanwhile).
    // `connect` is a repair verb the gate never holds, so it may run ahead of a probe.
    expect(byTarget(probe.order)).toEqual(byTarget(expected));
  });

  it("closes admission typed for every waiter when the session fails", async () => {
    const { session } = await open();
    const target = session.bindTarget(descriptor("alpha"), { signal: undefined });
    const lease = new Uint8Array(32).fill(1);
    const settled = Promise.allSettled(
      Array.from({ length: 5 }, () => target.proofTerminalStatus(lease)),
    );
    await session.stopAdmission();
    const results = await settled;
    // Every request waited behind the target's handshake: none was sent, and each is refused
    // typed `ownerUnavailable` (never `operationDenied`), marked for the next owner.
    for (const result of results) {
      expect(result).toMatchObject({ status: "rejected", reason: { code: "ownerUnavailable" } });
      expect(isUnsentOwnerError((result as PromiseRejectedResult).reason)).toBe(true);
    }
  });

  it("serves a structured password id whose host is the bound alias (no invalidOperands)", async () => {
    const { session } = await open();
    const target = session.bindTarget(descriptor("work-box", { authMode: "password" }), {
      signal: undefined,
    });
    const runtimeId = "ssh:host=work-box&auth=password&transport=direct-ssh";
    await expect(
      target.probeSshOwnerWorkspaceReadiness({
        executionTargetId: runtimeId,
        workspaceRoot: "/srv/app",
      } as never),
    ).resolves.toEqual({ ready: true });
    await expect(
      target.probeSshOwnerWorkspaceReadiness({
        executionTargetId: "ssh:host=other-box&auth=password&transport=direct-ssh",
        workspaceRoot: "/srv/app",
      } as never),
    ).rejects.toMatchObject({ code: "invalidOperands" });
  });

  it("reports owner refusals in plain words, never the internal code or module", async () => {
    probe.fail = (operation) =>
      operation.kind === "proofWorkspaceReadiness" ? "workspacePathDenied" : undefined;
    const { session } = await open();
    const target = session.bindTarget(descriptor("alpha"), { signal: undefined });
    const failure = await target
      .probeSshOwnerWorkspaceReadiness({
        executionTargetId: "ssh:alpha",
        workspaceRoot: "/",
      } as never)
      .catch((error: unknown) => error as SshOwnerClientOwnerError);
    expect(failure).toMatchObject({ code: "workspacePathDenied" });
    expect((failure as Error).message).not.toMatch(/picker proof|workspacePathDenied/u);
    // A host-side refusal is the host's own answer, value-free (the web names the host);
    // bigbud adds no folder policy of its own.
    expect((failure as Error).message).toBe(
      "This SSH host refused this workspace folder: it is missing, the SSH user cannot open it, or it is reached through a symlink.",
    );
  });
});
