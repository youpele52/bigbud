import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod } from "node:fs/promises";
import { createServer } from "node:http";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { createOrchestrationSystem } from "../orchestration/Layers/OrchestrationEngine.test.helpers.ts";
import { PeerGrantRepositoryLive } from "../persistence/Layers/PeerGrants.ts";
import { PeerGrantRepository } from "../persistence/Services/PeerGrants.ts";
import { peerActionForRequest, readPeerCredential } from "./peerAuthorization.credential.ts";
import { openPeerScopedSsh } from "./peerScoped.ssh.fixture.ts";

it.runIf(process.platform === "darwin" && process.env.BIGBUD_TEST_PEER_SCOPED_SSH === "1")(
  "uses the pinned peer key and the worker's forced command for each HTTP request",
  async () => {
    const system = await createOrchestrationSystem();
    try {
      const grants = await system.runSql(
        Effect.service(PeerGrantRepository).pipe(Effect.provide(PeerGrantRepositoryLive)),
      );
      const live = await openPeerScopedSsh({
        issueGrant: async ({ coordinator, worker, workspaceRoot, coordinatorKeyFingerprint }) => {
          const ceiling = {
            runtimeMode: "approval-required",
            providers: ["codex"],
            workspaceRoots: [workspaceRoot],
          } as const;
          return system.run(
            grants.issue({
              localCeiling: ceiling,
              grant: {
                grantId: randomUUID(),
                coordinatorAuthorityId: coordinator.authority.authorityId,
                workerAuthorityId: worker.authority.authorityId,
                coordinatorKeyFingerprint,
                ceiling,
                actions: ["delegate", "status", "cancel"],
                issuedAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
                revokedAt: null,
              },
            }),
          );
        },
      });
      await live.coordinatorOwner.assertHeld();
      await live.workerOwner.assertHeld();
      expect(live.coordinatorOwner.stateDir).not.toBe(live.workerOwner.stateDir);
      let status = 409;
      const seen: unknown[] = [];
      const server = createServer((req, res) => {
        req.resume();
        seen.push(readPeerCredential(req.headers));
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ action: peerActionForRequest(req.method!, req.url!) }));
      });
      try {
        server.listen(live.socketPath);
        await once(server, "listening");
        await chmod(live.socketPath, 0o600);
        for (const action of ["delegate", "status", "cancel"] as const) {
          expect(await live.request(action, { grantId: randomUUID() })).toEqual({
            status: 409,
            body: { action },
          });
          expect(seen.pop()).toEqual({
            grantId: live.grant.grantId,
            coordinatorAuthorityId: live.coordinator.authority.authorityId,
            keyFingerprint: live.pairing.coordinatorKeyFingerprint,
          });
        }
        status = 200;
        expect(
          await live.transport.request({
            pairing: live.pairing,
            action: "status",
            body: {},
            signal: AbortSignal.timeout(10000),
            deadlineMs: 10000,
          }),
        ).toEqual({ _tag: "ok", body: { action: "status" } });
        expect(seen.pop()).toMatchObject({ grantId: live.grant.grantId });
        await chmod(live.socketPath, 0o660);
        await expect(live.request("status", {})).rejects.toThrow();
        expect(seen).toHaveLength(0);
      } finally {
        server.close();
        await live.close();
      }
    } finally {
      await system.dispose();
    }
  },
);
