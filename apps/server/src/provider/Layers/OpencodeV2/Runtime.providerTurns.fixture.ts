import { expect } from "vitest";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import type { V2RuntimeHttpFixture } from "./Runtime.fixture.ts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import { reportAfterIdle } from "./Runtime.subagents.native.fixture.ts";

export const modelSelection = {
  provider: "opencodeV2",
  subProviderID: "synthetic-provider",
  model: "synthetic-model",
} as const;

/** A finished user turn that launched one background child, which has not reported yet. */
export async function finishedTurnWithChild(
  runtime: OpencodeV2Runtime,
  http: V2RuntimeHttpFixture,
  directory: string,
  name: string,
) {
  const threadId = ThreadId.make(name);
  const start = { threadId, cwd: directory, modelSelection, runtimeMode: "full-access" } as const;
  const started = await runtime.start(start);
  http.autoComplete = false;
  await runtime.send({
    threadId,
    modelSelection,
    requestMessageId: MessageId.make(`${name}-request`),
    input: "synthetic",
  });
  const session = runtime.get(threadId);
  const messages = http.messages.get(session.native.id)!;
  const { turn, wake } = reportAfterIdle();
  messages.push(...turn);
  http.inbox.set(session.native.id, []);
  await runtime.reconcile(session);
  expect(session.row?.state).toBe("terminal");
  return { threadId, start, started, session, messages, wake };
}

export const ofType = <T extends ProviderRuntimeEvent["type"]>(
  events: ProviderRuntimeEvent[],
  type: T,
) =>
  events.filter(
    (event): event is Extract<ProviderRuntimeEvent, { type: T }> => event.type === type,
  );
