import { MobilePairingExchangeResponse } from "@bigbud/contracts/server/mobile";
import { RemoteBackendMobileDescriptor } from "@bigbud/contracts/server/remoteBackendHandshake.ts";
import {
  desktopRoutesWithLock,
  mobileSettings,
  realMobileRemoteControl,
} from "./server.mobile.gateway.fixtures.ts";
import { assert, it } from "@effect/vitest";
import { chmod, stat } from "node:fs/promises";
import { join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import { HttpClient, HttpServer } from "effect/http";

import {
  buildAppUnderTest,
  getHttpServerUrl,
  serverHttpTestLayer,
  serverTestLayer,
} from "./server.test.helpers.ts";
import * as NetAddress from "effect/net/NetAddress";

it.layer(serverTestLayer)("server router seam > mobile pairing http", (it) => {
  it.effect(
    "keeps web pairing available on an uninitialized group-writable root without changing its mode",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mobile-legacy-" });
        if (process.getuid) yield* Effect.promise(() => chmod(stateDir, 0o775));
        const before = yield* Effect.promise(() => stat(stateDir));
        const mobile = yield* realMobileRemoteControl;
        const pairing = yield* mobile.createPairing({
          baseUrl: "https://web.invalid/mobile",
          backendBaseUrl: "https://desk.ts.net",
          scope: "read-only",
        });
        yield* buildAppUnderTest({
          config: { stateDir },
          routes: desktopRoutesWithLock,
          layers: { mobileRemoteControl: mobile },
        });
        const response = yield* HttpClient.get("/api/mobile/handshake");
        assert.equal(response.status, 404);
        assert.equal(response.headers["cache-control"], "no-store");
        assert.equal(
          (yield* HttpClient.get(`/api/mobile/pairing/${pairing.pairingId}`)).status,
          200,
        );
        assert.equal((yield* Effect.promise(() => stat(stateDir))).mode, before.mode);
        assert.isFalse(yield* fs.exists(join(stateDir, "desktop-mobile.pin")));
        assert.isFalse(yield* fs.exists(join(stateDir, "desktop-mobile-identity")));
      }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("fails closed without disclosing or replacing a broken desktop pin", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mobile-descriptor-" });
      const pin = join(stateDir, "desktop-mobile.pin");
      yield* fs.writeFileString(pin, "corrupt-private-pin", { mode: 0o600 });
      yield* buildAppUnderTest({ config: { stateDir }, routes: desktopRoutesWithLock });
      const response = yield* HttpClient.get("/api/mobile/handshake");
      assert.equal(response.status, 503);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(yield* response.text, "");
      assert.equal(yield* fs.readFileString(pin), "corrupt-private-pin");
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect(
    "serves a public no-store desktop descriptor with current consent and startup readiness",
    () =>
      Effect.gen(function* () {
        let enabled = false;
        let ready = true;
        yield* buildAppUnderTest({
          routes: desktopRoutesWithLock,
          layers: {
            serverSettings: { getSettings: Effect.sync(() => mobileSettings(enabled)) },
            serverRuntimeStartup: {
              awaitCommandReady: Effect.suspend(() => (ready ? Effect.void : Effect.never)),
            },
          },
        });
        if (process.platform === "win32") {
          assert.equal((yield* HttpClient.get("/api/mobile/handshake")).status, 404);
          return;
        }
        const read = Effect.gen(function* () {
          const response = yield* HttpClient.get("/api/mobile/handshake");
          assert.equal(response.status, 200);
          assert.equal(response.headers["cache-control"], "no-store");
          return Schema.decodeUnknownSync(RemoteBackendMobileDescriptor, {
            onExcessProperty: "error",
          })(yield* response.json);
        });
        const first = yield* read;
        assert.equal(first.handshakeRevision, 1);
        assert.equal(first.mobileRpcRevision, 1);
        assert.isFalse(first.mobileCapable);
        enabled = true;
        assert.deepEqual(yield* read, { ...first, mobileCapable: true });
        ready = false;
        assert.deepEqual(yield* read, first);
      }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("binds the test server to the client's IPv4 loopback address", () =>
    Effect.gen(function* () {
      const server = yield* HttpServer.HttpServer;
      assert.equal(server.address._tag, "InetAddressV4");
      if (server.address._tag === "InetAddressV4") {
        assert.equal(NetAddress.formatHost(server.address), "127.0.0.1");
      }
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("returns 404 for an unknown mobile pairing id", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const response = yield* HttpClient.get("/api/mobile/pairing/pairing-missing");
      assert.equal(response.status, 404);
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("returns pairing status from the mobile remote control service", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          mobileRemoteControl: {
            getPairingStatus: () =>
              Effect.succeed({
                pairingId: "pairing-1",
                scope: "thread-control",
                expiresAt: "2026-06-24T12:00:00.000Z",
                enabled: true,
                available: true,
              }),
          },
        },
      });

      const response = yield* HttpClient.get("/api/mobile/pairing/pairing-1");
      assert.equal(response.status, 200);
      assert.deepEqual(yield* response.json, {
        pairingId: "pairing-1",
        scope: "thread-control",
        expiresAt: "2026-06-24T12:00:00.000Z",
        enabled: true,
        available: true,
      });
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("rejects invalid pairing exchanges", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          mobileRemoteControl: {
            exchangePairing: () => Effect.fail(new Error("invalid pairing")),
          },
        },
      });

      const url = yield* getHttpServerUrl("/api/mobile/pairing/pairing-1/exchange");
      const response = yield* Effect.promise(() =>
        fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            secret: "secret-1",
            label: "iphone",
          }),
        }),
      );
      assert.equal(response.status, 401);
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("exchanges a pairing into a mobile session payload", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          mobileRemoteControl: {
            exchangePairing: () =>
              Effect.succeed({
                websocketOrigin: "wss://desk.ts.net:8443",
                sessionId: "session-1",
                token: "token-1",
                scope: "thread-control",
                createdAt: "2026-06-24T12:00:00.000Z",
                expiresAt: "2026-07-01T12:00:00.000Z",
                lastUsedAt: null,
                revokedAt: null,
                label: "iphone",
              }),
          },
        },
      });

      const url = yield* getHttpServerUrl("/api/mobile/pairing/pairing-1/exchange");
      const response = yield* Effect.promise(() =>
        fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            secret: "secret-1",
            label: "iphone",
          }),
        }),
      );
      assert.equal(response.status, 200);
      const body = (yield* Effect.promise(() => response.json())) as {
        readonly sessionId: string;
        readonly sessionToken: string;
        readonly scope: string;
        readonly expiresAt: string;
        readonly websocketUrl: string;
      };
      assert.deepEqual(
        {
          ...body,
          websocketUrl: "normalized",
        },
        {
          sessionId: "session-1",
          sessionToken: "token-1",
          scope: "thread-control",
          expiresAt: "2026-07-01T12:00:00.000Z",
          websocketUrl: "normalized",
        },
      );
      assert.equal(body.websocketUrl, "wss://desk.ts.net:8443/mobile-ws?token=token-1");
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect(
    "uses only the consumed pairing origin, never forwarded headers or the hosted web origin",
    () =>
      Effect.gen(function* () {
        const mobile = yield* realMobileRemoteControl;
        yield* buildAppUnderTest({ layers: { mobileRemoteControl: mobile } });
        for (const [backendBaseUrl, expected] of [
          ["https://desk.ts.net:8443", "wss://desk.ts.net:8443"],
          ["http://127.0.0.1:1234", "ws://127.0.0.1:1234"],
          ["https://desk.ts.net@wrong.invalid", null],
          ["https://desk.ts.net/other", null],
          ["https://desk.ts.net?host=wrong.invalid", null],
          ["https://desk.ts.net#secret", null],
          ["file:///tmp", null],
        ] as const) {
          const pairing = yield* mobile.createPairing({
            baseUrl: "https://web.invalid/mobile",
            backendBaseUrl,
            scope: "read-only",
          });
          const url = yield* getHttpServerUrl(`/api/mobile/pairing/${pairing.pairingId}/exchange`);
          const response = yield* Effect.promise(() =>
            fetch(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-forwarded-host": "wrong.invalid",
                "x-forwarded-proto": "https",
              },
              body: JSON.stringify({ secret: pairing.secret, label: "test" }),
            }),
          );
          if (!expected) {
            assert.equal(response.status, 401);
            assert.isTrue((yield* mobile.getPairingStatus(pairing.pairingId))?.available);
            continue;
          }
          assert.equal(response.status, 200);
          const body = Schema.decodeUnknownSync(MobilePairingExchangeResponse)(
            yield* Effect.promise(() => response.json()),
          );
          assert.equal(
            body.websocketUrl,
            `${expected}/mobile-ws?token=${encodeURIComponent(body.sessionToken)}`,
          );
        }
        assert.lengthOf(yield* mobile.listSessions, 2);
      }).pipe(Effect.provide(serverHttpTestLayer)),
  );

  it.effect("returns CORS headers for mobile pairing preflight requests", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          mobileRemoteControl: {
            getPairingStatus: () =>
              Effect.succeed({
                pairingId: "pairing-1",
                scope: "thread-control",
                expiresAt: "2026-06-24T12:00:00.000Z",
                enabled: true,
                available: true,
              }),
          },
        },
      });

      const url = yield* getHttpServerUrl("/api/mobile/pairing/pairing-1/exchange");
      const response = yield* Effect.promise(() =>
        fetch(url, {
          method: "OPTIONS",
          headers: {
            "access-control-request-method": "POST",
            origin: "http://localhost:5740",
          },
        }),
      );
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.include(response.headers.get("access-control-allow-methods") ?? "", "POST");
      assert.include(response.headers.get("access-control-allow-methods") ?? "", "GET");
      assert.equal(response.headers.get("access-control-allow-private-network"), "true");
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
