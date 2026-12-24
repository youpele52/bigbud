import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("pinned RPC repair runtime parity", () => {
  it("resolves the compiled exports actually used by packaged bundles", () => {
    const serverPath = require.resolve("effect/rpc/RpcServer");
    const clientPath = require.resolve("effect/rpc/RpcClient");
    expect(serverPath).toContain("/dist/rpc/RpcServer.js");
    expect(clientPath).toContain("/dist/rpc/RpcClient.js");
    const server = readFileSync(serverPath, "utf8");
    const client = readFileSync(clientPath, "utf8");
    // patches/effect@4.2.1.patch: request finalizers finish before the client sees the exit,
    // the exit is written even when a finalizer fails, including after a chunk fails to encode.
    expect(server).toContain(
      "Effect.flatMap(Effect.exit(close), closed => Effect.andThen(write, closed))",
    );
    expect(server).toContain("return close ? closeThenWrite(close, write) : write");
    expect(server).toContain('if (encodeFailed && tag === "Chunk") return Effect.failCause(cause)');
    // patches/effect@4.2.1.patch: shutdown, global defects and protocol errors interrupt server
    // requests once each, after the callers resume.
    expect(client).toContain('entry._tag === "Queue" || !callersSendInterrupt');
    expect(client).toContain("sendInterrupt(id, [], entry.context)");
    expect(client).toContain("cancellation owns the wire request even after a terminal response");
    expect(client).toContain("requestId => Effect.ignore(Effect.timeout(send(clientId, {");
  });
});
