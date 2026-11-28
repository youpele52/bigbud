import { CommandId } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel } from "./projectorReadModel.ts";
import { asEventId, asProjectId } from "./decider.test.helpers.ts";
import { projectEvent } from "./projector.ts";

const create = (workspaceRoot: string, workspaceExecutionTargetId: string) => {
  const now = new Date().toISOString();
  return Effect.runPromise(
    Effect.flip(
      decideOrchestrationCommand({
        command: {
          type: "project.create",
          commandId: CommandId.makeUnsafe(`cmd-${workspaceRoot}`),
          projectId: asProjectId("project-root"),
          title: "Root",
          workspaceRoot,
          executionTargetId: workspaceExecutionTargetId,
          createdAt: now,
        } as never,
        readModel: createEmptyReadModel(now),
      }),
    ),
  );
};

describe("SSH workspace root admission in the decider", () => {
  it("refuses a non-normalized SSH workspace root before any event", async () => {
    for (const root of ["//", "/srv/../etc"]) {
      const error = await create(root, "ssh:box");
      expect(error).toMatchObject({ _tag: "OrchestrationCommandInvariantError" });
      expect(String((error as { detail?: unknown }).detail)).toContain(
        "plain absolute folder path",
      );
    }
  });

  it("admits the remote root, local workspaces and normal SSH folders", async () => {
    const now = new Date().toISOString();
    for (const [root, target] of [
      ["/", "local"],
      ["/", "ssh:root"],
      ["/srv/app", "ssh:box"],
    ] as const) {
      const result = await Effect.runPromise(
        decideOrchestrationCommand({
          command: {
            type: "project.create",
            commandId: CommandId.makeUnsafe(`cmd-ok-${target}-${root}`),
            projectId: asProjectId(`project-${target}`),
            title: "Ok",
            workspaceRoot: root,
            executionTargetId: target,
            createdAt: now,
          } as never,
          readModel: createEmptyReadModel(now),
        }),
      );
      const first = (Array.isArray(result) ? result[0] : result) as { readonly type: string };
      expect(first.type).toBe("project.created");
    }
  });

  it("refuses moving an SSH workspace to a refused root with project.meta.update too", async () => {
    const now = new Date().toISOString();
    const readModel = await Effect.runPromise(
      projectEvent(createEmptyReadModel(now), {
        sequence: 1,
        eventId: asEventId("evt-ssh-root"),
        aggregateKind: "project",
        aggregateId: asProjectId("project-ssh"),
        type: "project.created",
        occurredAt: now,
        commandId: CommandId.makeUnsafe("cmd-ssh-root"),
        causationEventId: null,
        correlationId: CommandId.makeUnsafe("cmd-ssh-root"),
        metadata: {},
        payload: {
          projectId: asProjectId("project-ssh"),
          title: "Box",
          workspaceRoot: "/srv/app",
          executionTargetId: "ssh:box",
          workspaceExecutionTargetId: "ssh:box",
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        } as never,
      }),
    );
    for (const [workspaceRoot, said] of [
      ["/srv/app/", "plain absolute folder path"],
      ["/srv/./app", "plain absolute folder path"],
    ] as const) {
      const error = await Effect.runPromise(
        Effect.flip(
          decideOrchestrationCommand({
            command: {
              type: "project.meta.update",
              commandId: CommandId.makeUnsafe(`cmd-meta-${workspaceRoot}`),
              projectId: asProjectId("project-ssh"),
              workspaceRoot,
            } as never,
            readModel,
          }),
        ),
      );
      expect(error).toMatchObject({ _tag: "OrchestrationCommandInvariantError" });
      // The root guard refuses it, before the generic "use project.reconfigure" refusal.
      expect(String((error as { detail?: unknown }).detail)).toContain(said);
    }
  });
});
