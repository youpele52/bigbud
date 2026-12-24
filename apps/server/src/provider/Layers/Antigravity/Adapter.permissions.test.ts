import { type ApprovalRequestId, type RuntimeMode, TurnId } from "@bigbud/contracts";
import { Deferred, Effect, Fiber } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
import { makeAntigravityPermissionHandler } from "./Adapter.permissions.ts";
import { makeAntigravityElicitationHandler } from "./Adapter.questions.ts";
import { AGY_THREAD, recordEvents } from "./Adapter.test.helpers.ts";

const TURN = TurnId.make("turn-agy");
const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always", kind: "allow_always" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
] as const;

const request = (
  toolCall: Partial<EffectAcpSchema.ToolCallUpdate> & { toolCallId: string },
): EffectAcpSchema.RequestPermissionRequest =>
  ({ sessionId: "s", toolCall, options: [...OPTIONS] }) as never;

const COMMAND = request({
  toolCallId: "call_1",
  kind: "execute",
  title: "sleep 20",
  rawInput: { CommandLine: "sleep 20 && echo done" },
});
const EDIT_INSIDE = request({
  toolCallId: "call_2",
  kind: "edit",
  locations: [{ path: "/tmp/agy-project/a.ts" }],
});
const READ = request({ toolCallId: "call_3", kind: "read" });
const QUESTION = request({ toolCallId: "interaction_1", title: "Proceed?" });

function setup(runtimeMode: RuntimeMode, turnId: TurnId | null = TURN, subject?: unknown) {
  const recorder = recordEvents();
  const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
  const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
  const deps = {
    ...recorder,
    threadId: AGY_THREAD,
    sessionEpoch: 0,
    pendingApprovals,
    pendingUserInputs,
    getActiveTurnId: () => turnId ?? undefined,
    runtimeMode,
    roots: { cwd: "/tmp/agy-project" },
    acp: {
      takeRawPermissionRequest: () =>
        Effect.succeed(subject === undefined ? undefined : { subject }),
    },
  };
  return {
    ...recorder,
    pendingApprovals,
    pendingUserInputs,
    handle: makeAntigravityPermissionHandler(deps),
    elicit: makeAntigravityElicitationHandler(deps),
  };
}

const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

/** Runs the handler until it opens a request, answers it, and returns the reply. */
async function answered(
  harness: ReturnType<typeof setup>,
  params: EffectAcpSchema.RequestPermissionRequest,
  decision: "accept" | "acceptForSession" | "decline" | "cancel",
) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(harness.handle(params));
      while (harness.pendingApprovals.size === 0) yield* Effect.yieldNow;
      const [pending] = [...harness.pendingApprovals.values()];
      yield* Deferred.succeed(pending!.decision, decision);
      return yield* Fiber.join(fiber);
    }),
  );
}

describe("Antigravity permission policy (D4)", () => {
  it("always allows reads, once", async () => {
    for (const mode of ["approval-required", "auto-accept-edits", "full-access"] as const) {
      expect(await Effect.runPromise(setup(mode).handle(READ))).toEqual(selected("allow"));
    }
  });

  it("allows workspace edits in auto-accept-edits and asks for commands", async () => {
    const harness = setup("auto-accept-edits");
    expect(await Effect.runPromise(harness.handle(EDIT_INSIDE))).toEqual(selected("allow"));
    expect(await answered(harness, COMMAND, "decline")).toEqual(selected("deny"));
  });

  it("asks when agy's native raw-input path leaves the workspace", async () => {
    for (const key of ["Path", "TargetFile", "AbsolutePath"]) {
      const harness = setup("auto-accept-edits");
      const outside = request({
        toolCallId: `call_${key}`,
        kind: "edit",
        locations: [{ path: "/tmp/agy-project/a.ts" }],
        rawInput: { [key]: "/etc/agy-outside.txt" },
      });
      expect(await answered(harness, outside, "decline")).toEqual(selected("deny"));
    }
  });

  it("treats a command subject as execute even when the kind says edit", async () => {
    const harness = setup("auto-accept-edits", TURN, { type: "command" });
    expect(await answered(harness, EDIT_INSIDE, "accept")).toEqual(selected("allow"));
  });

  it("asks in approval-required with the full command and maps decisions", async () => {
    const harness = setup("approval-required");
    expect(await answered(harness, COMMAND, "accept")).toEqual(selected("allow"));
    const opened = harness.events.find((event) => event.type === "request.opened");
    expect(JSON.stringify(opened)).toContain("sleep 20 && echo done");
    // agy offers no allow-always: acceptForSession is answered allow-once.
    expect(await answered(harness, COMMAND, "acceptForSession")).toEqual(selected("allow"));
    expect(await answered(harness, COMMAND, "cancel")).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(harness.types().filter((type) => type === "request.resolved")).toHaveLength(3);
  });

  it("full-access allows once and never sends allow_always", async () => {
    const reply = await Effect.runPromise(setup("full-access").handle(COMMAND));
    expect(reply).toEqual(selected("allow"));
    expect(JSON.stringify(reply)).not.toContain("always");
  });

  it("full-access never answers a question automatically", async () => {
    const harness = setup("full-access");
    const reply = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(harness.handle(QUESTION));
        while (harness.pendingUserInputs.size === 0) yield* Effect.yieldNow;
        expect(harness.types()).toContain("user-input.requested");
        const [pending] = [...harness.pendingUserInputs.values()];
        yield* Deferred.succeed(pending!.answers, { interaction_1: "deny" });
        return yield* Fiber.join(fiber);
      }),
    );
    expect(reply).toEqual(selected("deny"));
  });

  it("cancels a permission request or question that arrives with no active turn", async () => {
    const harness = setup("full-access", null);
    for (const params of [COMMAND, READ, QUESTION]) {
      expect(await Effect.runPromise(harness.handle(params))).toEqual({
        outcome: { outcome: "cancelled" },
      });
    }
    expect(await Effect.runPromise(harness.elicit({ mode: "form" }))).toEqual({
      action: "cancel",
    });
    expect(harness.events).toEqual([]);
  });
});

describe("Antigravity elicitation questions (G6)", () => {
  const FORM = {
    mode: "form",
    message: "The agent has a question.",
    toolCallId: "call_q",
    requestedSchema: {
      type: "object",
      properties: {
        q1: {
          type: "string",
          title: "Proceed?",
          oneOf: [
            { const: "1", title: "yes" },
            { const: "2", title: "no" },
          ],
        },
        q1_other: { type: "string" },
      },
    },
  };

  it("asks the user even in full-access and replies with the 1-based index", async () => {
    const harness = setup("full-access");
    const reply = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(harness.elicit(FORM));
        while (harness.pendingUserInputs.size === 0) yield* Effect.yieldNow;
        const [pending] = [...harness.pendingUserInputs.values()];
        yield* Deferred.succeed(pending!.answers, { q1: "2" });
        return yield* Fiber.join(fiber);
      }),
    );
    expect(reply).toEqual({ action: "accept", content: { q1: "2" } });
    expect(harness.types()).toEqual(["user-input.requested", "user-input.resolved"]);
  });

  it("replies cancel when the question is dismissed", async () => {
    const harness = setup("approval-required");
    const reply = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(harness.elicit(FORM));
        while (harness.pendingUserInputs.size === 0) yield* Effect.yieldNow;
        const [pending] = [...harness.pendingUserInputs.values()];
        yield* Deferred.succeed(pending!.answers, {});
        return yield* Fiber.join(fiber);
      }),
    );
    expect(reply).toEqual({ action: "cancel" });
  });
});
