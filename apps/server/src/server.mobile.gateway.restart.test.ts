/**
 * End-to-end: restarting the mobile gateway drops open sockets but loses no
 * session. The gateway holds no state, so the phone reconnects through the
 * replacement with the same token and reads again without re-pairing.
 * Runs only when `BIGBUD_MOBILE_GATEWAY_BIN` points at a built gateway.
 */
import { ORCHESTRATION_WS_METHODS } from "@bigbud/contracts";
import { CommandId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { MOBILE_RECOVERY_WS_METHODS } from "@bigbud/contracts/server/mobile.recovery";
import { assert, it } from "@effect/vitest";
import { Effect, Exit, Scope, Stream } from "effect";

import {
  EXTERNAL_HOST,
  GATEWAY_BIN,
  fetchEffect,
  desktopRoutesWithLock,
  mobileSettings,
  realMobileRemoteControl,
  startGateway,
  withGatewayCredential,
} from "./server.mobile.gateway.fixtures.ts";
import {
  buildAppUnderTest,
  getWsServerUrl,
  makeDefaultOrchestrationReadModel,
  serverTestLayer,
} from "./server.test.helpers.ts";
import { serverHttpTestLayer } from "./server.test.http.ts";
import { withMobileWsRpcClient } from "./server.test.mobile.ts";

it.layer(serverTestLayer)("server router seam > mobile gateway restart", (it) => {
  it.effect.skipIf(!GATEWAY_BIN)(
    "keeps the paired session across a gateway restart on the same port",
    () =>
      Effect.gen(function* () {
        const credential = yield* withGatewayCredential;
        const mobile = yield* realMobileRemoteControl;
        yield* buildAppUnderTest({
          routes: desktopRoutesWithLock,
          layers: {
            serverSettings: { getSettings: Effect.succeed(mobileSettings(true)) },
            orchestrationEngine: {
              serverEpoch: "gateway-restart-epoch",
              readReplay: (requestedFromSequenceExclusive) =>
                Effect.succeed({
                  requestedFromSequenceExclusive,
                  retainedFromSequenceExclusive: 0,
                  earliestAvailableSequence: null,
                  latestSequence: 0,
                  availability: "available" as const,
                  complete: true,
                  events: [],
                }),
              openDeliveryLiveCapture: () =>
                Effect.succeed({
                  stream: Stream.empty,
                  isOverflowed: Effect.succeed(false),
                  close: Effect.void,
                }),
            },
            mobileRemoteControl: mobile,
            projectionSnapshotQuery: {
              getMobileRecoveryBaseline: () =>
                Effect.succeed({
                  snapshot: makeDefaultOrchestrationReadModel(),
                  snapshotSequence: 0,
                  selectedThread: null,
                }),
            },
          },
        });
        const backendPort = Number(new URL(yield* getWsServerUrl("/")).port);

        // First gateway, in its own scope so it can be stopped mid-test.
        const firstScope = yield* Scope.make();
        // Also closed on early failure, so the first gateway never outlives the test.
        yield* Effect.addFinalizer(() => Scope.close(firstScope, Exit.void));
        const first = yield* startGateway(backendPort, credential).pipe(Scope.provide(firstScope));
        const listen = `127.0.0.1:${first.port}`;
        const handshake = `http://${listen}/api/mobile/handshake`;
        const descriptor = yield* fetchEffect(handshake);
        assert.equal(descriptor.status, process.platform === "win32" ? 404 : 200);
        const pairing = yield* mobile.createPairing({
          scope: "read-only",
          baseUrl: `https://${EXTERNAL_HOST}/mobile`,
          backendBaseUrl: `https://${EXTERNAL_HOST}`,
        });
        const exchange = yield* fetchEffect(
          `http://${listen}/api/mobile/pairing/${pairing.pairingId}/exchange`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ secret: pairing.secret, label: "gateway-restart" }),
          },
        );
        assert.equal(exchange.status, 200);
        const { sessionToken } = JSON.parse(exchange.body) as { sessionToken: string };
        const wsUrl = `ws://${listen}/mobile-ws?token=${encodeURIComponent(sessionToken)}`;

        // The open socket fails once its gateway is gone.
        const acrossStop = yield* Effect.scoped(
          withMobileWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const before = yield* client[MOBILE_RECOVERY_WS_METHODS.getBaseline]({
                recoveryAttemptId: "before",
              });
              assert.equal(before.recoveryAttemptId, "before");
              yield* Scope.close(firstScope, Exit.void);
              return yield* client[ORCHESTRATION_WS_METHODS.getSnapshot]({}).pipe(
                Effect.timeout("5 seconds"),
                Effect.result,
              );
            }),
          ),
        );
        assert.equal(acrossStop._tag, "Failure");

        // A replacement on the same port serves the same session; no re-pairing.
        yield* startGateway(backendPort, credential, listen);
        assert.deepEqual(yield* fetchEffect(handshake), descriptor);
        yield* Effect.scoped(
          withMobileWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const baseline = yield* client[MOBILE_RECOVERY_WS_METHODS.getBaseline]({
                recoveryAttemptId: "after",
              });
              assert.equal(baseline.recoveryAttemptId, "after");
              assert.isAtLeast(baseline.snapshot.threads.length, 1);
              const frames = yield* client[MOBILE_RECOVERY_WS_METHODS.subscribe]({
                recoveryAttemptId: baseline.recoveryAttemptId,
                serverEpoch: baseline.serverEpoch,
                baselineSequence: baseline.snapshotSequence,
              }).pipe(Stream.take(1), Stream.runCollect, Effect.timeout("5 seconds"));
              assert.deepEqual(Array.from(frames), [
                {
                  type: "caught-up",
                  version: 1,
                  route: "direct-unmanaged",
                  recoveryAttemptId: "after",
                  serverEpoch: baseline.serverEpoch,
                  throughSequence: baseline.snapshotSequence,
                },
              ]);
              const denied = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
                type: "thread.turn.interrupt",
                commandId: CommandId.make("denied-after-restart"),
                threadId: ThreadId.make("thread-default"),
                createdAt: "2026-11-14T00:00:00.000Z",
              }).pipe(Effect.result);
              assert.equal(denied._tag, "Failure");
              if (denied._tag === "Failure")
                assert.include(JSON.stringify(denied.failure), "scope");
            }),
          ),
        );
        const sessions = yield* mobile.listSessions;
        assert.equal(sessions.filter((session) => session.revokedAt === null).length, 1);
      }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
