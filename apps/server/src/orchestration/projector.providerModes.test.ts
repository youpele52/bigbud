import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { projectEvent } from "./projector.ts";
import { createEmptyReadModel } from "./projectorReadModel.ts";
import { makeEvent } from "./projector.test.helpers.ts";

const createdAt = "2026-12-21T08:00:00.000Z";
const selection = { access: { option: "full-access" }, mode: { option: "plan" } };

const event = (sequence: number, type: string, payload: Record<string, unknown>) =>
  makeEvent({
    sequence,
    type: type as never,
    aggregateKind: "thread",
    aggregateId: "thread-1",
    occurredAt: createdAt,
    commandId: `cmd-${sequence}`,
    payload: { threadId: "thread-1", ...payload },
  });

const created = (extra: Record<string, unknown> = {}) =>
  event(1, "thread.created", {
    projectId: "project-1",
    title: "demo",
    modelSelection: { provider: "codex", model: "gpt-5.3-codex" },
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: null,
    worktreePath: null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  });

async function project(events: ReadonlyArray<ReturnType<typeof makeEvent>>) {
  let model = createEmptyReadModel(createdAt);
  for (const next of events) model = await Effect.runPromise(projectEvent(model, next));
  return model;
}

describe("orchestration projector — provider modes", () => {
  it("stores the selection from thread.created and defaults it to null", async () => {
    expect(
      (await project([created({ providerModeSelection: selection })])).threads[0],
    ).toMatchObject({ providerModeSelection: selection });
    expect((await project([created()])).threads[0]?.providerModeSelection).toBeNull();
  });

  it("sets the selection and both derived legacy values", async () => {
    const model = await project([
      created(),
      event(2, "thread.provider-modes-set", {
        selection: { access: { option: "auto-accept-edits" } },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        updatedAt: createdAt,
      }),
    ]);
    expect(model.threads[0]).toMatchObject({
      providerModeSelection: { access: { option: "auto-accept-edits" } },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
    });
  });

  it("clears the selection when a legacy event changes a value, and only then", async () => {
    const unchanged = await project([
      created({ providerModeSelection: selection }),
      event(2, "thread.runtime-mode-set", { runtimeMode: "full-access", updatedAt: createdAt }),
    ]);
    expect(unchanged.threads[0]?.providerModeSelection).toEqual(selection);

    const changed = await project([
      created({ providerModeSelection: selection }),
      event(2, "thread.interaction-mode-set", { interactionMode: "default", updatedAt: createdAt }),
    ]);
    expect(changed.threads[0]).toMatchObject({
      providerModeSelection: null,
      interactionMode: "default",
    });
  });
});
