import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { Effect, Queue, Schema, Sink, Stdio, Stream } from "effect";
import * as AcpClient from "effect-acp/client";
import * as AcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import { antigravitySessionMeta } from "./AntigravityAcpSupport.version.ts";

/** Recorded from agy 1.6.1 (macOS arm64) in a throwaway profile; ids and tier redacted. */
const fixture = JSON.parse(
  NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "fixtures", "antigravity-initialize.json"),
    "utf8",
  ),
) as { initialize: unknown; sessionNew: unknown };

describe("Antigravity ACP fixture (G1)", () => {
  it("decodes initialize and session/new with bigbud's schema", () => {
    const init = Schema.decodeUnknownSync(AcpSchema.InitializeResponse)(fixture.initialize);
    expect(init.protocolVersion).toBe(1);
    expect(init.agentInfo?.version).toBe("1.6.1");
    expect(init.authMethods?.map((method) => method.id)).toContain("oauth-personal");
    expect(init.agentCapabilities?.sessionCapabilities?.resume).toBeDefined();
    const created = Schema.decodeUnknownSync(AcpSchema.NewSessionResponse)(fixture.sessionNew);
    expect(created.configOptions?.map((option) => option.id)).toEqual([
      "model",
      "thought_level",
      "mode",
    ]);
  });

  it("runs initialize, authenticate and session/new with mcpServers and _meta", async () => {
    const sent = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const incoming = yield* Queue.unbounded<Uint8Array>();
          const requests: Array<{ id: number; method: string; params: unknown }> = [];
          const reply = (id: number, result: unknown) =>
            Queue.offerUnsafe(
              incoming,
              new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`),
            );
          const results: Record<string, unknown> = {
            initialize: fixture.initialize,
            authenticate: { _meta: { antigravity: { tier: { id: "<redacted>" } } } },
            "session/new": fixture.sessionNew,
          };
          let buffer = "";
          const stdio = Stdio.make({
            args: Effect.succeed([]),
            stdin: Stream.fromQueue(incoming),
            stdout: () =>
              Sink.forEach((chunk: string | Uint8Array) =>
                Effect.sync(() => {
                  buffer += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
                  const lines = buffer.split("\n");
                  buffer = lines.pop() ?? "";
                  for (const line of lines.filter((entry) => entry.trim())) {
                    const message = JSON.parse(line) as {
                      id: number;
                      method: string;
                      params: unknown;
                    };
                    requests.push(message);
                    reply(message.id, results[message.method]);
                  }
                }),
              ),
            stderr: () => Sink.drain,
          });
          const client = yield* AcpClient.make(stdio);
          const init = yield* client.agent.initialize({
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
              elicitation: { form: {} },
            },
            clientInfo: { name: "bigbud", version: "0.0.0" },
          });
          yield* client.agent.authenticate({ methodId: "oauth-personal" });
          const meta = antigravitySessionMeta(init, ["bigbud_orchestration"]);
          const created = yield* client.agent.createSession({
            cwd: "/work",
            mcpServers: [
              { name: "bigbud_orchestration", command: "node", args: ["s.js"], env: [] },
            ],
            ...(meta ? { _meta: meta } : {}),
          });
          expect(created.sessionId).toBe("00000000-0000-4000-8000-000000000001");
          return requests;
        }),
      ),
    );
    expect(sent.map((request) => request.method)).toEqual([
      "initialize",
      "authenticate",
      "session/new",
    ]);
    expect(sent[2]?.params).toMatchObject({
      cwd: "/work",
      mcpServers: [{ name: "bigbud_orchestration" }],
      _meta: { antigravity: { eagerMcpServers: ["bigbud_orchestration"] } },
    });
  });
});
