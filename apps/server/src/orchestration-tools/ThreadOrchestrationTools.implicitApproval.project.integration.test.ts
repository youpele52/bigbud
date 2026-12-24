import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ChatAttachment, OrchestrationCommand } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it } from "vitest";

import { createCommands } from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { makeThreadCoordinationGrants } from "./Layers/ThreadCoordinationGrants.ts";
import {
  makeTestCoordination,
  messageEvent,
  projectAttachment,
  turnStartEvent,
} from "./ThreadCoordinationConfirmation.test.helpers.ts";
import type { ThreadCoordinationDeps } from "./ThreadCoordinationConfirmation.ts";
import type { requireThreadCoordinationConfirmation } from "./ThreadOrchestrationTools.access.ts";
import { moveThreadViaOrchestration } from "./ThreadOrchestrationTools.organization.ts";
import { renameThreadViaOrchestration } from "./ThreadOrchestrationTools.rename.ts";
import { sendThreadMessageViaOrchestration } from "./ThreadOrchestrationTools.sendMessage.ts";
import {
  callerId,
  otherProjectId,
  projectId,
  targetId,
  withDormantThreads,
} from "./ThreadOrchestrationTools.restart.fixture.ts";
import { resetThreadTitleLockForTests } from "./ThreadTitleLock.ts";

const at = "2026-11-10T12:00:00.000Z";
const secondForeignId = ThreadId.make("second-foreign-thread");

/** The composer's submit, optionally with a project dropped into it. */
const userSubmit = (input: { readonly id: string; readonly drop?: string }) =>
  ({
    type: "thread.message.submit",
    commandId: CommandId.make(`client-${input.id}`),
    threadId: callerId,
    message: {
      messageId: MessageId.make(input.id),
      text: "have a thread in the dropped project say hi",
      attachments: input.drop ? [projectAttachment(input.drop, "Foreign")] : [],
    },
    delivery: "auto",
    createdAt: at,
  }) as OrchestrationCommand;

type Fixture = Parameters<Parameters<typeof withDormantThreads>[1]>[0];

const defaultCoordination = (fixture: Fixture) => ({
  grants: Effect.runSync(makeThreadCoordinationGrants()),
  eventStore: fixture.eventStore,
});

const tools = (
  fixture: Fixture,
  coordination: ThreadCoordinationDeps = defaultCoordination(fixture),
) => {
  const send = (threadId: ThreadId, invocationId: string) =>
    fixture.runtime.runPromise(
      sendThreadMessageViaOrchestration({
        orchestrationEngine: fixture.engine,
        threadDelegationRepository: fixture.repository,
        coordination,
        callerThreadId: callerId,
        threadId,
        message: "hi",
        delivery: "queue",
        invocationId,
      }),
    );
  const submit = (command: OrchestrationCommand) =>
    fixture.runtime.runPromise(fixture.engine.dispatch(command));
  return { coordination, send, submit };
};

it("messages a thread in the dropped project with no prompt, recording no grant", async () => {
  await withDormantThreads({ foreign: true }, async (fixture) => {
    const { grants, eventStore } = defaultCoordination(fixture);
    const { send, submit } = tools(fixture, { grants, eventStore });
    await submit(userSubmit({ id: "ask-drop", drop: otherProjectId }));
    expect(await send(targetId, "hi-1")).toMatchObject({ delivery: "queued" });
    expect(await Effect.runPromise(grants.listIssuedChallenges(callerId))).toEqual([]);
    expect(await Effect.runPromise(grants.hasGrant(callerId, otherProjectId))).toBe(false);
    expect(await Effect.runPromise(grants.hasLine(callerId, targetId))).toBe(true);
  });
});

it("opens only the line to the messaged thread; a later request needs confirmation elsewhere", async () => {
  await withDormantThreads({ foreign: true }, async (fixture) => {
    // The caller's user turns come from a log, so a later request is a real new turn.
    const { coordination, log } = makeTestCoordination();
    const { send, submit } = tools(fixture, coordination);
    for (const command of createCommands(otherProjectId, [secondForeignId])) {
      if (command.type === "thread.create") await submit(command);
    }
    const userAsks = (attachments: ReadonlyArray<ChatAttachment>) => {
      const sequence = log.nextSequence();
      const commandId = `client-submit-${sequence}`;
      log.push(
        messageEvent({ threadId: callerId, sequence, text: "say hi", attachments, commandId }),
        turnStartEvent({
          threadId: callerId,
          sequence: log.nextSequence(),
          messageId: `message-${sequence}`,
          commandId,
        }),
      );
    };
    userAsks([projectAttachment(otherProjectId)]);
    expect(await send(targetId, "hi-1")).toMatchObject({ delivery: "queued" });
    userAsks([]);
    expect(await send(targetId, "hi-2")).toMatchObject({ delivery: "queued" });
    expect(await send(secondForeignId, "hi-3")).toMatchObject({
      status: "confirmation_required",
    });
  });
});

it("asks when the request dropped a different project", async () => {
  await withDormantThreads({ foreign: true }, async (fixture) => {
    const { send, submit } = tools(fixture);
    await submit(userSubmit({ id: "ask-own", drop: projectId }));
    expect(await send(targetId, "hi-own")).toMatchObject({ status: "confirmation_required" });
  });
});

it("never renames or moves a thread on the strength of a dropped project", async () => {
  // The exported confirmation (rename's path) cannot even be handed a project-reference flag.
  type ConfirmationInput = Parameters<typeof requireThreadCoordinationConfirmation>[0];
  const acceptsProjectReference: "acceptProjectReference" extends keyof ConfirmationInput
    ? true
    : false = false;
  expect(acceptsProjectReference).toBe(false);
  await withDormantThreads({ foreign: true }, async (fixture) => {
    resetThreadTitleLockForTests();
    const { coordination, submit } = tools(fixture);
    await submit(userSubmit({ id: "ask-organize", drop: otherProjectId }));
    const base = {
      orchestrationEngine: fixture.engine,
      threadDelegationRepository: fixture.repository,
      coordination,
      threadId: callerId,
      targetThreadId: targetId,
    };
    await expect(
      fixture.runtime.runPromise(renameThreadViaOrchestration({ ...base, title: "Say hi" })),
    ).resolves.toMatchObject({ status: "confirmation_required" });
    await expect(
      fixture.runtime.runPromise(
        moveThreadViaOrchestration({ ...base, state: "done", invocationId: "move-1" }),
      ),
    ).resolves.toMatchObject({ status: "confirmation_required" });
  });
});
