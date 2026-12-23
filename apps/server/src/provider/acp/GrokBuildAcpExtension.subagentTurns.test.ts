/** Grok Build's turn ends, background detection and the fields its children carry. */
import { describe, expect, it } from "vitest";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../providerSubagents.capabilities.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import {
  grokFrames,
  makeGrokHarness,
  rootSessionOf,
  type GrokFrame,
} from "./GrokBuildAcpExtension.subagents.test.helpers.ts";

const snapshots = (events: ReadonlyArray<AcpParsedSessionEvent>) =>
  events.flatMap((event) => (event._tag === "SubagentUpdated" ? [event.subagent] : []));

const background = grokFrames("background");
const root = rootSessionOf(background);

const turnCompleted = (promptId: string, stopReason: string): GrokFrame => ({
  method: "_x.ai/session_notification",
  params: {
    sessionId: root,
    update: { sessionUpdate: "turn_completed", prompt_id: promptId, stop_reason: stopReason },
  },
});

describe("Grok Build turn_completed", () => {
  it.each([
    ["end_turn", "completed"],
    ["cancelled", "interrupted"],
    ["max_tokens", "failed"],
    ["", "failed"],
  ])("maps stop reason %j to %s", async (stopReason, state) => {
    const harness = makeGrokHarness(root);
    harness.routing.notePromptReturned("end_turn");
    await harness.feed(turnCompleted("subagent-completed-x#1", stopReason));
    expect(harness.takeQueued()).toEqual([{ _tag: "AgentTurnCompleted", state }]);
  });

  it("ignores a late turn_completed of the user's own prompt", async () => {
    const harness = makeGrokHarness(root);
    const reply = background[4]!;
    harness.routing.notePromptStarted();
    await harness.feed(reply);
    harness.routing.notePromptReturned("end_turn");
    harness.takeQueued();
    await harness.feed(turnCompleted(reply.params._meta.promptId, "end_turn"));
    expect(harness.takeQueued()).toEqual([]);
  });
});

describe("Grok Build background detection", () => {
  const replayTo = async (name: "foreground" | "background", end: number) => {
    const frames = grokFrames(name);
    const harness = makeGrokHarness(rootSessionOf(frames));
    harness.routing.notePromptStarted();
    for (const frame of frames.slice(0, end)) await harness.feed(frame);
    return harness;
  };

  it("marks a child still running when its spawn call completes, whatever the text says", async () => {
    const harness = makeGrokHarness(root);
    harness.routing.notePromptStarted();
    await harness.feed(background[1]!);
    const completed = structuredClone(background[2]!);
    completed.params.update.rawOutput = { type: "Text", text: "Démarré en arrière-plan." };
    await harness.feed(completed);
    expect(snapshots(harness.takeQueued()).at(-1)).toMatchObject({ background: true });
  });

  it("leaves a finished foreground child alone", async () => {
    const harness = await replayTo("foreground", 7);
    harness.routing.notePromptReturned("end_turn");
    expect(snapshots(harness.takeQueued()).at(-1)?.background).toBeUndefined();
  });

  it.each([
    ["end_turn", true],
    ["cancelled", undefined],
    [undefined, undefined],
  ])("on a prompt ending with %s", async (stopReason, expected) => {
    const harness = await replayTo("background", 2);
    harness.takeQueued();
    harness.routing.notePromptReturned(stopReason);
    expect(snapshots(harness.takeQueued()).at(-1)?.background).toBe(expected);
  });
});

describe("Grok Build subagent fields", () => {
  it("produces the declared depth, step, tool and progress fields", async () => {
    const harness = await (async () => {
      const made = makeGrokHarness(root);
      for (const frame of background.slice(0, 4)) await made.feed(frame);
      return made;
    })();
    const childSessionId = background[3]!.params.sessionId;
    await harness.feed({
      method: "session/update",
      params: {
        sessionId: childSessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Wait" } },
      },
    });
    await harness.feed(background[6]!);
    expect(snapshots(harness.takeQueued()).at(-1)).toMatchObject({
      depth: 1,
      lastToolName: "run_terminal_command",
      recentSteps: [expect.objectContaining({ status: "running" })],
      text: "Wait",
    });
    expect(PROVIDER_SUBAGENT_CAPABILITIES.cursor.fields).toEqual(
      expect.arrayContaining(["depth", "recentSteps", "lastToolName", "progressSummary"]),
    );
  });
});
