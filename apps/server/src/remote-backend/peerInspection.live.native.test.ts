import { randomUUID } from "node:crypto";
import { Effect, Layer, Scope, Exit } from "effect";
import {
  PeerCoordinatorLive,
  getPeerCoordinator,
} from "../peer-orchestration/peerCoordinator.layer.ts";
import {
  registerSshOwnerProductionOwner,
  readSshOwnerProductionOwner,
} from "../ssh/sshOwnerProductionRegistry.ts";
import { preparePeerInspection } from "../peer-orchestration/peerInspection.turn.ts";
import { expect, it, vi } from "vitest";
import { confirmPairing } from "./peerInspection.backend.fixture.ts";

const run = Effect.runPromise;
const binary = process.env.BIGBUD_TEST_AGENT_BINARY;
const liveTest = it.runIf(
  process.platform === "darwin" &&
    process.arch === "arm64" &&
    !!binary &&
    process.env.BIGBUD_TEST_PEER_SCOPED_SSH === "1",
);
import { start, content } from "./peerInspection.live.fixture.ts";

liveTest(
  "real pairing: recover a lost ack over pinned SSH after restarting both backend stores",
  async () => {
    const f = await start();
    try {
      const { turnId, threadId } = await f.send();
      let lost = false;
      const via = f.client(threadId, {
        request: async (input) => {
          const reply = await f.live.transport.request(input);
          if (input.action === "status" && reply._tag === "ok") {
            lost = true;
            return { _tag: "unreachable", message: "lost reply" };
          }
          return reply;
        },
      });
      const calls = vi.spyOn(f.connection, "request");
      await run(via.prepare(turnId));
      await run(via.pickup(turnId));
      expect(
        calls.mock.calls.filter(
          ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
        ),
      ).toHaveLength(0);
      await expect(run(via.run(turnId))).rejects.toThrow();
      expect(lost).toBe(true);
      expect(
        calls.mock.calls.filter(
          ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
        ),
      ).toHaveLength(1);
      expect(await run(f.a.sql`SELECT state FROM peer_inspection_dispatches`)).toEqual([
        { state: "result" },
      ]);
      expect(await run(f.b.sql`SELECT state FROM peer_scoped_inspections`)).toEqual([
        { state: "acknowledged" },
      ]);
      await f.restart();
      const again = vi.spyOn(f.connection, "request");
      const client = f.client(threadId);
      // Host pin probes count toward OpenSSH's default per-source no-auth
      // budget. Respect the cooldown before redelivery; do not change sshd.
      await run(Effect.sleep("17 seconds"));
      const result = await run(client.run(turnId));
      expect(result).toMatchObject({ bytes: Buffer.byteLength(content) });
      expect(await run(client.run(turnId))).toEqual(result);
      expect(
        again.mock.calls.filter(
          ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
        ),
      ).toHaveLength(0);
      const rows = await run(f.a.sql`SELECT * FROM peer_inspection_dispatches`);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(content);
      expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
      expect(await run(f.b.sql`SELECT * FROM provider_session_runtime`)).toEqual([]);
    } finally {
      await f.close();
    }
  },
  90000,
);

liveTest("refuses an unenrolled worker with no ordinary provider fallback", async () => {
  const f = await start(false);
  try {
    const { client, turnId } = await f.send();
    await expect(run(client.run(turnId))).rejects.toThrow();
    expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
    expect(await run(f.b.sql`SELECT * FROM peer_scoped_inspections`)).toEqual([]);
  } finally {
    await f.close();
  }
});

liveTest.each(["recipient", "ticket"])(
  "rejects changed %s and malformed requests on the authenticated channel",
  async (group) => {
    const f = await start();
    try {
      const { client, turnId } = await f.send();
      const calls = vi.spyOn(f.connection, "request");
      await run(client.prepare(turnId));
      const pickup = { ...(await f.request(turnId)), phase: "pickup" };
      const variants =
        group === "recipient"
          ? [
              { workerAuthorityId: f.a.authorityId },
              { grantId: randomUUID() },
              { coordinatorThreadId: "different" },
              { leaf: "other.ts" },
            ]
          : [
              { ticket: randomUUID() },
              { task: "ordinary prompt" },
              { issuedAt: Date.now() - 61000 },
            ];
      for (const patch of variants) {
        const response = await f.live.request("delegate", { ...pickup, ...patch });
        expect([400, 403]).toContain(response.status);
      }
      expect(
        calls.mock.calls.some(
          ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
        ),
      ).toBe(false);
      expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

liveTest("rejects stale grants and revocation before pickup", async () => {
  const f = await start();
  try {
    const { client, turnId } = await f.send();
    const calls = vi.spyOn(f.connection, "request");
    await run(client.prepare(turnId));
    const pickup = { ...(await f.request(turnId)), phase: "pickup" };
    await run(client.cancel(turnId));
    await run(client.cancel(turnId));
    await expect(run(client.pickup(turnId))).rejects.toThrow();
    expect((await f.live.request("delegate", pickup)).body).toMatchObject({ state: "cancelled" });
    const second = await f.send();
    await run(second.client.prepare(second.turnId));
    await run(f.b.grants.revoke(f.live.grant.grantId, new Date().toISOString()));
    await expect(run(second.client.pickup(second.turnId))).rejects.toThrow();
    expect(
      calls.mock.calls.some(
        ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
      ),
    ).toBe(false);
    expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
  } finally {
    await f.close();
  }
});

liveTest.each(["cancel", "revoke"])(
  "%s while the native owner returns size metadata",
  async (mode) => {
    const f = await start();
    try {
      const { client, turnId } = await f.send();
      await run(client.prepare(turnId));
      await run(client.pickup(turnId));
      const bound = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const request = f.connection.request.bind(f.connection);
      const calls = vi.spyOn(f.connection, "request").mockImplementation(async (...args) => {
        const response = await request(...args);
        if (args[0].type === "scopedMetadataRequest" && !!args[0].value.measure) {
          bound.resolve();
          await release.promise;
        }
        return response;
      });
      const attempt = run(Effect.exit(client.run(turnId)));
      try {
        await Promise.race([
          bound.promise,
          attempt.then(() => {
            throw new Error("No owner measurement");
          }),
        ]);
        if (mode === "cancel") await run(client.cancel(turnId));
        else await run(f.b.grants.revoke(f.live.grant.grantId, new Date().toISOString()));
      } finally {
        release.resolve();
      }
      expect((await attempt)._tag).toBe("Failure");
      expect(calls.mock.calls.some(([frame]) => frame.type === "scopedReadRequest")).toBe(false);
      expect(await run(f.b.sql`SELECT result_id,bytes FROM peer_scoped_inspections`)).toEqual([
        { result_id: null, bytes: null },
      ]);
    } finally {
      await f.close();
    }
  },
  90000,
);

liveTest(
  "keeps a dedicated grant out of ordinary delegation after disabling the scoped listener",
  async () => {
    const f = await start();
    try {
      const { pairing } = f.live;
      const input = {
        dispatchId: randomUUID(),
        coordinatorThreadId: "foreign",
        workspaceRoot: pairing.workspaceRoot,
        provider: "codex",
        permissions: {
          runtimeMode: "approval-required",
          providers: ["codex"],
          workspaceRoots: [pairing.workspaceRoot],
        },
        title: "Rejected",
        task: "Do not start",
      };
      expect((await f.live.request("delegate", input)).status).toBe(403);
      await f.restart(false);
      expect((await f.live.request("delegate", input)).status).toBe(403);
      expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
      expect(await run(f.b.sql`SELECT * FROM provider_session_runtime`)).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

liveTest(
  "the production coordinator registration reads only the confirmed pairing and original user turn",
  async () => {
    const f = await start();
    const scope = await run(Scope.make());
    let unregister: (() => void) | undefined;
    try {
      expect(readSshOwnerProductionOwner()).toBeUndefined();
      expect(getPeerCoordinator()).toBeNull();
      unregister = registerSshOwnerProductionOwner(f.live.registration);
      await run(
        Layer.build(PeerCoordinatorLive.pipe(Layer.provide(f.a.common))).pipe(Scope.provide(scope)),
      );
      const saved = await confirmPairing(
        f.a.owner.stateDir,
        getPeerCoordinator()!.pairing,
        f.live.pairing,
      );
      expect(saved.pairings[0]).toMatchObject({
        state: "active",
        workerAuthorityId: f.b.authorityId,
        grantId: f.live.grant.grantId,
      });
      const { turnId, threadId, messageId, sequence } = await f.send();
      const current = {
        sql: f.a.sql,
        access: f.a.access,
        events: f.a.events,
        threadId,
        backendId: f.a.backendId,
        turnId,
      };
      const calls = vi.spyOn(f.connection, "request");
      expect((await run(preparePeerInspection({ ...current, turnId: "forged" }))).notice).toContain(
        "could not be confirmed",
      );
      expect(
        (await run(preparePeerInspection({ ...current, backendId: f.b.backendId }))).notice,
      ).toContain("could not be confirmed");
      expect(calls).not.toHaveBeenCalled();
      const result = await run(
        f.a.coordinator.prepare({ threadId, messageId, sequence, sessionEpoch: 1 }),
      );
      expect(result.notice).toContain(`${Buffer.byteLength(content)} bytes`);
      expect(result.turn).toBeNull();
      expect(result.notice).not.toContain(content);
      expect(
        calls.mock.calls.filter(
          ([frame]) => frame.type === "scopedMetadataRequest" && !!frame.value.measure,
        ),
      ).toHaveLength(1);
      expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
    } finally {
      await run(Scope.close(scope, Exit.void));
      unregister?.();
      await f.close();
    }
  },
);
