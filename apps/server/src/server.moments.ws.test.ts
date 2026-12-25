import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts";
import { MOMENTS_WS_METHODS } from "@bigbud/contracts/server/rpc.moments";
import { assert, it } from "@effect/vitest";
import { Effect, Stream } from "effect";

import { buildAppUnderTest, getWsServerUrl, serverTestLayer } from "./server.test.helpers.ts";
import { serverHttpTestLayer } from "./server.test.http.ts";
import { withRetriedWsRpcClient } from "./server.test.rpc.ts";
import { withRetriedMobileWsRpcClient } from "./server.test.mobile.ts";

const mobileSession = {
  sessionId: "session-1",
  token: "token-1",
  scope: "thread-control" as const,
  createdAt: "2026-06-24T12:00:00.000Z",
  expiresAt: "2026-07-01T12:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
  label: "iphone",
};

it.layer(serverTestLayer)("server router seam > moments", (it) => {
  it.effect("streams the built-in moments pool to the desktop client", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();
      const wsUrl = yield* getWsServerUrl("/ws");
      const events = yield* Effect.scoped(
        withRetriedWsRpcClient(wsUrl, (client) =>
          client[MOMENTS_WS_METHODS.subscribe]({}).pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.timeout("10 seconds"),
          ),
        ),
      );
      const ids = Array.from(events).flatMap((event) => event.moments.map((moment) => moment.id));
      assert.include(ids, "new-year-2027");
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("streams an empty pool while the moments setting is off", () =>
    Effect.gen(function* () {
      const off = { ...DEFAULT_SERVER_SETTINGS, moments: "off" as const };
      yield* buildAppUnderTest({
        layers: { serverSettings: { getSettings: Effect.succeed(off) } },
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      const events = yield* Effect.scoped(
        withRetriedWsRpcClient(wsUrl, (client) =>
          client[MOMENTS_WS_METHODS.subscribe]({}).pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.timeout("10 seconds"),
          ),
        ),
      );
      assert.deepStrictEqual(Array.from(events), [{ moments: [] }]);
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("admits the moments subscription on the mobile websocket", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          mobileRemoteControl: { validateSessionToken: () => Effect.succeed(mobileSession) },
        },
      });
      const wsUrl = yield* getWsServerUrl("/mobile-ws?token=token-1");
      const events = yield* Effect.scoped(
        withRetriedMobileWsRpcClient(wsUrl, (client) =>
          client[MOMENTS_WS_METHODS.subscribe]({}).pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.timeout("10 seconds"),
          ),
        ),
      );
      assert.strictEqual(events.length, 1);
      assert.include(
        Array.from(events)[0]!.moments.map((moment) => moment.id),
        "new-year-2027",
      );
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
