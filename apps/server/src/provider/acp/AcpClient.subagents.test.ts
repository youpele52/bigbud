import { Effect, Exit, Fiber, Queue, type Scope, Sink, Stdio, Stream } from "effect";
import * as AcpClient from "effect-acp/client";
import type * as AcpSchema from "effect-acp/schema";
import { canCancelSubagent, type SubagentUpdateNotification } from "effect-acp/subagents";
import { describe, expect, it } from "vitest";

/**
 * ACP v1.20 subagent updates arrive as `session/update` kinds the generated v0.11.3 schema does
 * not know. `subagent_update` must reach `handleSubagentUpdate`; any other unknown kind must be
 * dropped without closing the connection; malformed known kinds keep failing as before.
 */
const withClient = <A, E>(
  body: (harness: {
    readonly client: AcpClient.AcpClientShape;
    readonly send: (message: unknown) => Effect.Effect<void>;
    readonly written: () => ReadonlyArray<{ id?: unknown; method?: string }>;
    readonly waitFor: (predicate: () => boolean) => Effect.Effect<void>;
  }) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const incoming = yield* Queue.unbounded<Uint8Array>();
        const chunks: string[] = [];
        const stdio = Stdio.make({
          args: Effect.succeed([]),
          stdin: Stream.fromQueue(incoming),
          stdout: () =>
            Sink.forEach((chunk: string | Uint8Array) =>
              Effect.sync(() => {
                chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
              }),
            ),
          stderr: () => Sink.drain,
        });
        const client = yield* AcpClient.make(stdio);
        return yield* body({
          client,
          send: (message) =>
            Queue.offer(incoming, new TextEncoder().encode(`${JSON.stringify(message)}\n`)).pipe(
              Effect.asVoid,
            ),
          written: () =>
            chunks
              .join("")
              .split("\n")
              .filter((line) => line.trim().length > 0)
              .map((line) => JSON.parse(line) as { id?: unknown; method?: string }),
          waitFor: (predicate) =>
            Effect.gen(function* () {
              for (let attempt = 0; attempt < 200 && !predicate(); attempt += 1)
                yield* Effect.sleep("5 millis");
            }),
        });
      }),
    ),
  );

const update = (sessionId: string, body: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId, update: body },
});
const agentText = (text: string) =>
  update("parent", { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

describe("ACP subagent_update decoding", () => {
  it("decodes subagent_update and dispatches it to handleSubagentUpdate only", async () => {
    const { subagents, sessionUpdates } = await withClient(({ client, send, waitFor }) =>
      Effect.gen(function* () {
        const subagents: SubagentUpdateNotification[] = [];
        const sessionUpdates: AcpSchema.SessionNotification[] = [];
        yield* client.handleSessionUpdate((n) => Effect.sync(() => void sessionUpdates.push(n)));
        // Registered after the first update arrives: buffered like other notifications.
        yield* send(
          update("parent", {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            title: "Reviewer",
            description: "Reviews the diff",
            capabilities: { cancel: {} },
            state: { state: "running" },
          }),
        );
        yield* send(
          update("parent", {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            title: null,
            state: { state: "idle", stopReason: "cancelled" },
            capabilities: null,
          }),
        );
        yield* send(
          update("parent", {
            sessionUpdate: "subagent_update",
            sessionId: "child-2",
            state: { state: "_vendor_paused", detail: 1 },
          }),
        );
        yield* Effect.sleep("20 millis");
        yield* client.handleSubagentUpdate((n) => Effect.sync(() => void subagents.push(n)));
        yield* waitFor(() => subagents.length >= 3);
        return { subagents, sessionUpdates };
      }),
    );
    expect(sessionUpdates).toEqual([]);
    expect(subagents.map((n) => [n.sessionId, n.update.sessionId])).toEqual([
      ["parent", "child-1"],
      ["parent", "child-1"],
      ["parent", "child-2"],
    ]);
    expect(subagents[0]?.update).toMatchObject({
      title: "Reviewer",
      description: "Reviews the diff",
      state: { state: "running" },
    });
    expect(canCancelSubagent(subagents[0]?.update.capabilities)).toBe(true);
    expect(subagents[1]?.update.title).toBeNull();
    expect(subagents[1]?.update.state).toEqual({ state: "idle", stopReason: "cancelled" });
    expect(canCancelSubagent(subagents[1]?.update.capabilities)).toBe(false);
    expect(subagents[2]?.update.state?.state).toBe("_vendor_paused");
  });

  it("keeps a subagent_update whose state error is malformed", async () => {
    const errors = [
      { code: 1, message: "valid", data: { retry: false } },
      { code: "E1", message: "no numeric code" },
      { code: 1 },
      "boom",
      null,
    ];
    const states = await withClient(({ client, send, waitFor }) =>
      Effect.gen(function* () {
        const states: unknown[] = [];
        yield* client.handleSubagentUpdate((n) =>
          Effect.sync(() => void states.push(n.update.state)),
        );
        for (const error of errors)
          yield* send(
            update("parent", {
              sessionUpdate: "subagent_update",
              sessionId: "child-1",
              state: { state: "idle", stopReason: "error", error },
            }),
          );
        yield* waitFor(() => states.length >= errors.length);
        return states;
      }),
    );
    const idle = { state: "idle", stopReason: "error" };
    expect(states).toStrictEqual([
      { ...idle, error: errors[0] },
      { ...idle, error: { message: "no numeric code" } },
      idle,
      idle,
      { ...idle, error: null },
    ]);
  });

  it("drops unknown update kinds without closing the connection", async () => {
    const result = await withClient(({ client, send, written, waitFor }) =>
      Effect.gen(function* () {
        const texts: string[] = [];
        yield* client.handleSessionUpdate((n) =>
          Effect.sync(() => {
            if (
              n.update.sessionUpdate === "agent_message_chunk" &&
              n.update.content.type === "text"
            )
              texts.push(n.update.content.text);
          }),
        );
        const initialize = yield* client.agent
          .initialize({ protocolVersion: 1, clientCapabilities: {} })
          .pipe(Effect.forkScoped);
        yield* waitFor(() => written().some((line) => line.method === "initialize"));
        const id = written().find((line) => line.method === "initialize")?.id;
        yield* send(update("parent", { sessionUpdate: "session_message_chunk", content: {} }));
        yield* send(update("parent", { sessionUpdate: "some_future_kind" }));
        yield* send(agentText("still connected"));
        yield* send({ jsonrpc: "2.0", id, result: { protocolVersion: 1 } });
        const exit = yield* Fiber.await(initialize);
        yield* waitFor(() => texts.length > 0);
        return { exit, texts };
      }),
    );
    expect(Exit.isSuccess(result.exit)).toBe(true);
    expect(result.texts).toEqual(["still connected"]);
  });

  it("decodes existing update kinds as before", async () => {
    const updates = await withClient(({ client, send, waitFor }) =>
      Effect.gen(function* () {
        const updates: AcpSchema.SessionNotification[] = [];
        yield* client.handleSessionUpdate((n) => Effect.sync(() => void updates.push(n)));
        yield* send(agentText("hello"));
        yield* send(update("parent", { sessionUpdate: "usage_update", size: 10, used: 4 }));
        yield* waitFor(() => updates.length >= 2);
        return updates;
      }),
    );
    expect(updates).toEqual([
      {
        sessionId: "parent",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } },
      },
      { sessionId: "parent", update: { sessionUpdate: "usage_update", size: 10, used: 4 } },
    ]);
  });

  it("ignores session content items in tool calls and permission requests", async () => {
    const session = { type: "session", sessionId: "child-1" };
    const text = { type: "content", content: { type: "text", text: "kept" } };
    const { updates, permissions } = await withClient(({ client, send, written, waitFor }) =>
      Effect.gen(function* () {
        const updates: AcpSchema.SessionNotification[] = [];
        const permissions: AcpSchema.RequestPermissionRequest[] = [];
        yield* client.handleSessionUpdate((n) => Effect.sync(() => void updates.push(n)));
        yield* client.handleRequestPermission((request) =>
          Effect.sync(() => {
            permissions.push(request);
            return { outcome: { outcome: "cancelled" as const } };
          }),
        );
        const toolCall = { toolCallId: "call-1", title: "Delegate", content: [session, text] };
        yield* send(update("parent", { sessionUpdate: "tool_call", ...toolCall }));
        yield* send(
          update("parent", {
            sessionUpdate: "tool_call_update",
            toolCallId: "call-1",
            content: [session],
          }),
        );
        yield* send({
          jsonrpc: "2.0",
          id: 7,
          method: "session/request_permission",
          params: { sessionId: "parent", options: [], toolCall },
        });
        yield* waitFor(() => updates.length >= 2 && written().some((line) => line.id === 7));
        return { updates, permissions };
      }),
    );
    expect(updates.map((n) => n.update)).toMatchObject([
      { sessionUpdate: "tool_call", content: [text] },
      { sessionUpdate: "tool_call_update", content: [] },
    ]);
    expect(permissions[0]?.toolCall.content).toEqual([text]);
  });

  it.each([
    ["a malformed known kind", { sessionUpdate: "agent_message_chunk" }],
    ["a malformed subagent_update", { sessionUpdate: "subagent_update", title: "no id" }],
  ])("keeps failing the connection for %s", async (_label, body) => {
    const exit = await withClient(({ client, send, written, waitFor }) =>
      Effect.gen(function* () {
        const initialize = yield* client.agent
          .initialize({ protocolVersion: 1, clientCapabilities: {} })
          .pipe(Effect.forkScoped);
        yield* waitFor(() => written().some((line) => line.method === "initialize"));
        yield* send(update("parent", body));
        return yield* Fiber.await(initialize);
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("session/update");
  });
});
