import { Effect, Queue, Schema, Sink, Stdio, Stream } from "effect";
import * as AcpClient from "effect-acp/client";
import { expect, it } from "vitest";

import {
  makeAcpRawPermissionRequestCapture,
  withRawPermissionCapture,
} from "./AcpSessionRuntime.rawRequests.ts";

/** agy 1.6.1's `run_command` permission request (Phase 0 evidence, G6), plus a `subject`. */
const agyPermissionParams = {
  sessionId: "session-1",
  subject: { type: "command", command: "sleep 20" },
  toolCall: {
    sessionUpdate: "tool_call",
    toolCallId: "call_15099251179849518756",
    name: "run_command",
    kind: "execute",
    status: "pending",
    title: "sleep 20",
    rawInput: { CommandLine: "sleep 20", WaitMsBeforeAsync: 5000 },
  },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ],
};

const withClient = <A>(
  run: (input: {
    readonly client: AcpClient.AcpClientShape;
    readonly send: (message: unknown) => Effect.Effect<unknown>;
    readonly replies: () => Array<{ id: unknown; result?: unknown; error?: unknown }>;
  }) => Effect.Effect<A>,
  options: AcpClient.AcpClientOptions = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const incoming = yield* Queue.unbounded<Uint8Array>();
        const written: string[] = [];
        const stdio = Stdio.make({
          args: Effect.succeed([]),
          stdin: Stream.fromQueue(incoming),
          stdout: () =>
            Sink.forEach((chunk: string | Uint8Array) =>
              Effect.sync(() => {
                written.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
              }),
            ),
          stderr: () => Sink.drain,
        });
        const client = yield* AcpClient.make(stdio, options);
        return yield* run({
          client,
          send: (message) =>
            Queue.offer(incoming, new TextEncoder().encode(`${JSON.stringify(message)}\n`)),
          replies: () =>
            written
              .join("")
              .split("\n")
              .filter((line) => line.trim().length > 0)
              .map((line) => JSON.parse(line)),
        });
      }),
    ),
  );

const waitFor = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200 && !check(); attempt += 1) yield* Effect.sleep("10 millis");
  });

it("routes elicitation/create to a handler registered the way the runtime registers it", async () => {
  const received: unknown[] = [];
  const replies = await withClient(({ client, send, replies }) =>
    Effect.gen(function* () {
      yield* client.handleExtRequest("elicitation/create", Schema.Unknown, (params) => {
        received.push(params);
        return Effect.succeed({ action: "accept", content: { q1: "1" } });
      });
      yield* send({
        jsonrpc: "2.0",
        id: "7",
        method: "elicitation/create",
        params: { sessionId: "session-1", mode: "form", message: "Proceed?" },
      });
      yield* waitFor(() => replies().length > 0);
      return replies();
    }),
  );
  expect(received).toEqual([{ sessionId: "session-1", mode: "form", message: "Proceed?" }]);
  expect(replies).toEqual([
    expect.objectContaining({ id: "7", result: { action: "accept", content: { q1: "1" } } }),
  ]);
});

it("keeps the raw permission params, subject included, for the permission handler", async () => {
  const capture = makeAcpRawPermissionRequestCapture();
  const logging = withRawPermissionCapture(undefined, capture);
  const seen: Array<{ decoded: unknown; raw: unknown }> = [];
  await withClient(
    ({ client, send, replies }) =>
      Effect.gen(function* () {
        yield* client.handleRequestPermission((request) =>
          Effect.sync(() => {
            seen.push({ decoded: request, raw: capture.take(request.toolCall.toolCallId) });
            return { outcome: { outcome: "selected", optionId: "allow" } } as const;
          }),
        );
        yield* send({
          jsonrpc: "2.0",
          id: "1",
          method: "session/request_permission",
          params: agyPermissionParams,
        });
        yield* waitFor(() => replies().length > 0);
      }),
    logging ?? {},
  );
  expect(seen).toHaveLength(1);
  expect(seen[0]?.decoded).not.toHaveProperty("subject");
  expect(seen[0]?.raw).toMatchObject({
    subject: { type: "command" },
    toolCall: { kind: "execute", rawInput: { CommandLine: "sleep 20" } },
  });
  expect(capture.take(agyPermissionParams.toolCall.toolCallId)).toBeUndefined();
});

it("leaves protocol logging untouched when capture is off", () => {
  const logging = { logIncoming: false };
  expect(withRawPermissionCapture(logging, undefined)).toBe(logging);
});
