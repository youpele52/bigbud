import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WS_MAX_INBOUND_MESSAGE_BYTES } from "@bigbud/contracts/constants/websocket.constant.ts";
import { Effect, Exit, Layer, Scope } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { afterEach, describe, expect, it } from "vitest";

import { remoteUnixHttpServerLive } from "./server.platform.ts";
import { serveIsolatedRemoteRoutes } from "./server.remote.listener.ts";

/**
 * E4c second review, finding 13: the WebSocket message limit reaches both runtimes through
 * Effect's built-in `websocket` server options (`maxPayload` for Node's `ws`,
 * `maxPayloadLength` for Bun). Node: the production listener refuses a frame declaring one byte
 * over 128 MiB at once (close 1009) and keeps one declaring exactly 128 MiB open (it waits for
 * the payload). Bun can't run under Vitest, so its check is that the installed `BunHttpServer`
 * forwards `websocket` options to `Bun.serve` and that the platform layer sets the limit.
 */
const EchoRoute = HttpRouter.add(
  "GET",
  "/ws",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const socket = yield* request.upgrade;
    // Drain until the peer goes away; the limit is enforced before frames reach the reader.
    yield* Effect.scoped(
      Effect.flatMap(socket.reader, (reader) => Effect.forever(reader.pull)),
    ).pipe(Effect.ignore);
    return HttpServerResponse.empty();
  }).pipe(Effect.orDie),
);

const upgradeRequest = [
  "GET /ws HTTP/1.1",
  "Host: localhost",
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "",
  "",
].join("\r\n");

/** A masked binary frame header declaring `length` payload bytes (none sent). */
function frameHeader(length: number): Buffer {
  const header = Buffer.alloc(14);
  header[0] = 0x82;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return header; // mask key: four zero bytes
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Upgrades, sends the header, then reports whether the server closed within `waitMs`. */
async function sendHeader(path: string, length: number, waitMs: number) {
  return new Promise<{ readonly closeCode?: number }>((resolve, reject) => {
    const socket: Socket = connect(path);
    let upgraded = false;
    socket.once("error", reject);
    socket.once("connect", () => socket.write(upgradeRequest));
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({});
    }, waitMs);
    socket.on("data", (chunk: Buffer) => {
      if (!upgraded) {
        upgraded = true;
        expect(String(chunk)).toMatch(/^HTTP\/1\.1 101 /);
        socket.write(frameHeader(length));
        return;
      }
      // A close frame: 0x88, length, then the status code.
      if (chunk[0] === 0x88 && chunk.length >= 4) {
        clearTimeout(timer);
        socket.destroy();
        resolve({ closeCode: chunk.readUInt16BE(2) });
      }
    });
  });
}

describe("WebSocket message limit (E4c second review)", () => {
  it("Node refuses a message just over 128 MiB and accepts one just under", async () => {
    const root = await mkdtemp(join(tmpdir(), "bb-wsmax-"));
    roots.push(root);
    const path = join(root, "s.sock");
    const scope = Effect.runSync(Scope.make());
    await Effect.runPromise(
      Layer.buildWithScope(
        serveIsolatedRemoteRoutes(EchoRoute).pipe(Layer.provide(remoteUnixHttpServerLive(path))),
        scope,
      ),
    );
    try {
      expect(await sendHeader(path, WS_MAX_INBOUND_MESSAGE_BYTES + 1, 2_000)).toEqual({
        closeCode: 1009,
      });
      expect(await sendHeader(path, WS_MAX_INBOUND_MESSAGE_BYTES, 500)).toEqual({});
    } finally {
      await Effect.runPromiseExit(Scope.close(scope, Exit.void));
    }
  });

  it("Bun's server receives the same limit", () => {
    const require = createRequire(import.meta.url);
    const bun = readFileSync(require.resolve("@effect/platform-bun/BunHttpServer"), "utf8");
    expect(bun).toMatch(/websocket: \{\s*\.\.\.websocket,/);
    const platform = readFileSync(new URL("./server.platform.ts", import.meta.url), "utf8");
    expect(
      platform.match(/websocket: \{ maxPayloadLength: WS_MAX_INBOUND_MESSAGE_BYTES \}/g)?.length,
    ).toBe(2);
    expect(
      platform.match(/websocket: \{ maxPayload: WS_MAX_INBOUND_MESSAGE_BYTES \}/g)?.length,
    ).toBe(2);
    expect(WS_MAX_INBOUND_MESSAGE_BYTES).toBe(128 * 1024 * 1024);
  });
});
