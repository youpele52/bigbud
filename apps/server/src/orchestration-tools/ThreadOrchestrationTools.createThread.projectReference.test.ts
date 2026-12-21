import type { ChatAttachment } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { createThreadViaOrchestration } from "./ThreadOrchestrationTools.createThread.ts";
import {
  callerProjectId,
  callerThreadId,
  makeSystem,
  sourceMessageId,
  targetProjectId,
} from "./ThreadOrchestrationTools.createThread.test.helpers.ts";
import {
  makeTestCoordination,
  messageEvent,
  projectAttachment,
  threadAttachment,
  turnStartEvent,
} from "./ThreadCoordinationConfirmation.test.helpers.ts";

/** The user's own requests, oldest first, each starting a turn on the caller thread. */
const createAfter = async (requests: ReadonlyArray<ReadonlyArray<ChatAttachment>>) => {
  const system = makeSystem();
  const { coordination, grants, log } = makeTestCoordination();
  for (const attachments of requests) {
    const sequence = log.nextSequence();
    const commandId = `client-submit-${sequence}`;
    log.push(
      messageEvent({
        threadId: callerThreadId,
        sequence,
        text: "have a thread in the dropped project fix the build",
        attachments,
        commandId,
      }),
      turnStartEvent({
        threadId: callerThreadId,
        sequence: log.nextSequence(),
        messageId: `message-${sequence}`,
        commandId,
      }),
    );
  }
  const result = await Effect.runPromise(
    createThreadViaOrchestration({
      orchestrationEngine: system.engine,
      threadDelegationRepository: system.repository,
      projectionThreadWatchRepository: system.projectionThreadWatchRepository,
      coordination,
      callerThreadId,
      sourceMessageId,
      invocationId: "invocation-dropped-project",
      title: "Child",
      task: "Fix the build",
      projectId: targetProjectId,
      watchForCompletion: false,
    }),
  );
  return { result, system, grants };
};

describe("create_thread into a project the user dropped", () => {
  it("creates there with no confirmation and records no grant", async () => {
    const { result, system, grants } = await createAfter([[projectAttachment(targetProjectId)]]);
    expect(result).toMatchObject({ accepted: true, replayed: false });
    expect(system.dispatch.mock.calls[0]?.[0]).toMatchObject({
      type: "thread.create",
      projectId: targetProjectId,
    });
    expect(await Effect.runPromise(grants.hasGrant(callerThreadId, targetProjectId))).toBe(false);
  });

  it.each([
    ["another project dropped", [projectAttachment(callerProjectId)]],
    ["a thread ID equal to the project ID attached", [threadAttachment(targetProjectId)]],
  ] as const)("asks with %s", async (_name, attachments) => {
    const { result, system } = await createAfter([attachments]);
    expect(result).toMatchObject({ status: "confirmation_required" });
    expect(system.dispatch).not.toHaveBeenCalled();
  });

  it("asks when the drop was on an older message, not the latest request", async () => {
    const { result, system } = await createAfter([[projectAttachment(targetProjectId)], []]);
    expect(result).toMatchObject({ status: "confirmation_required" });
    expect(system.dispatch).not.toHaveBeenCalled();
  });
});
