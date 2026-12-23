import { Effect, Queue, Ref } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import { makeAcpRuntimeSubagentRouting } from "./AcpSessionRuntime.subagents.ts";
import {
  CHILD,
  PARENT,
  agentText,
  announceChild,
  childToolCall,
  subagentUpdate,
} from "./AcpSubagents.test.helpers.ts";

/** Routing over a real event queue; the root handler records what reached the parent. */
const harness = (
  options: { readonly enabled: boolean; readonly failCancel?: string } = {
    enabled: true,
  },
) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<AcpParsedSessionEvent>();
    const root = yield* Ref.make<string | undefined>(undefined);
    const rootUpdates: Array<EffectAcpSchema.SessionNotification> = [];
    const cancels: Array<string> = [];
    const routing = makeAcpRuntimeSubagentRouting({
      enabled: options.enabled,
      queue,
      rootSessionId: Ref.get(root),
      handleRoot: (params) => Effect.sync(() => void rootUpdates.push(params)),
      cancelSession: (sessionId) =>
        sessionId === options.failCancel
          ? Effect.fail(new EffectAcpErrors.AcpTransportError({ detail: "closed", cause: null }))
          : Effect.sync(() => void cancels.push(sessionId)),
    });
    const drain = Queue.clear(queue);
    return { routing, root, rootUpdates, cancels, drain };
  });

const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect);

describe("ACP runtime session filter (plan Phase 4 step 2)", () => {
  it("passes every update to the root unchanged when the client did not opt in", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({ enabled: false });
        yield* Ref.set(h.root, PARENT);
        yield* h.routing.handleSessionUpdate(childToolCall("pending", "sess_other"));
        yield* h.routing.handleSubagentUpdate(announceChild);
        expect(h.rootUpdates).toHaveLength(1);
        expect(yield* h.drain).toEqual([]);
        expect(yield* h.routing.subagents.route("sess_other")).toEqual({ _tag: "Root" });
      }),
    ));

  it("passes updates through before the root session ID is known", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.routing.handleSessionUpdate(agentText("sess_replayed", "history"));
        expect(h.rootUpdates).toHaveLength(1);
        expect(yield* h.routing.subagents.route("sess_replayed")).toEqual({ _tag: "Root" });
      }),
    ));

  it("sends child updates to the subagent mapper and drops unknown sessions", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* Ref.set(h.root, PARENT);
        yield* h.routing.handleSubagentUpdate(announceChild);
        yield* h.routing.handleSessionUpdate(childToolCall("pending"));
        yield* h.routing.handleSessionUpdate(agentText(CHILD, "child reply"));
        yield* h.routing.handleSessionUpdate(agentText("sess_stranger", "not ours"));
        yield* h.routing.handleSessionUpdate(agentText(PARENT, "parent reply"));
        // Only the parent's own reply reaches the root handler.
        expect(h.rootUpdates.map((update) => update.sessionId)).toEqual([PARENT]);
        const events = yield* h.drain;
        expect(events.map((event) => event._tag)).toEqual(["SubagentUpdated", "SubagentUpdated"]);
        expect(events.every((event) => event._tag === "SubagentUpdated")).toBe(true);
        expect(yield* h.routing.subagents.route(CHILD)).toMatchObject({ _tag: "Child" });
        expect(yield* h.routing.subagents.route("sess_stranger")).toEqual({ _tag: "Unknown" });
        expect(yield* h.routing.subagents.route(undefined)).toEqual({ _tag: "Root" });
      }),
    ));

  it("drops a subagent_update for an unknown parent or before the session started", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.routing.handleSubagentUpdate(announceChild);
        yield* Ref.set(h.root, PARENT);
        yield* h.routing.handleSubagentUpdate(subagentUpdate({ sessionId: "x" }, "sess_unknown"));
        expect(yield* h.drain).toEqual([]);
        expect(yield* h.routing.subagents.route(CHILD)).toEqual({ _tag: "Unknown" });
      }),
    ));
});

describe("ACP runtime out-of-turn root output (plan Phase 4 step 7)", () => {
  it("marks root output only after a prompt returned and before the next one", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* Ref.set(h.root, PARENT);
        const tags = Effect.map(h.drain, (events) => events.map((event) => event._tag));
        // Before any prompt (for example after a resume): unchanged.
        yield* h.routing.handleSessionUpdate(agentText(PARENT, "resumed"));
        expect(yield* tags).toEqual([]);
        h.routing.notePromptStarted();
        yield* h.routing.handleSessionUpdate(agentText(PARENT, "in turn"));
        expect(yield* tags).toEqual([]);
        expect(h.routing.subagents.isOutOfTurn()).toBe(false);
        h.routing.notePromptReturned();
        expect(h.routing.subagents.isOutOfTurn()).toBe(true);
        yield* h.routing.handleSessionUpdate(agentText(PARENT, "child finished; here is why"));
        expect(yield* tags).toEqual(["OutOfTurnActivity"]);
        // Child activity is never the parent's own turn.
        yield* h.routing.handleSubagentUpdate(announceChild);
        yield* h.routing.handleSessionUpdate(childToolCall("pending"));
        expect(yield* tags).toEqual(["SubagentUpdated", "SubagentUpdated"]);
      }),
    ));
});

describe("ACP runtime subagent cancel (plan Phase 4 step 5)", () => {
  it("cancels live cancellable children deepest first and reports the rest", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({ enabled: true, failCancel: "sess_broken" });
        yield* Ref.set(h.root, PARENT);
        const announce = (update: Parameters<typeof subagentUpdate>[0], parent = PARENT) =>
          h.routing.handleSubagentUpdate(subagentUpdate(update, parent));
        yield* h.routing.handleSubagentUpdate(announceChild);
        yield* announce({ sessionId: "sess_nested", capabilities: { cancel: {} } }, CHILD);
        yield* announce({ sessionId: "sess_plain" });
        yield* announce({ sessionId: "sess_broken", capabilities: { cancel: {} } });
        yield* announce({
          sessionId: "sess_done",
          capabilities: { cancel: {} },
          state: { state: "idle" },
        });
        const result = yield* h.routing.subagents.cancelLive();
        expect(h.cancels).toEqual(["sess_nested", CHILD]);
        expect(result.cancelled.map((child) => child.sessionId)).toEqual(["sess_nested", CHILD]);
        expect(result.unconfirmed.map((child) => child.sessionId).toSorted()).toEqual([
          "sess_broken",
          "sess_plain",
        ]);
        const only = yield* h.routing.subagents.cancelLive([CHILD]);
        expect(only.cancelled.map((child) => child.sessionId)).toEqual([CHILD]);
      }),
    ));
});
