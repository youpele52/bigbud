import * as path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ThreadId,
  type ClientOrchestrationCommand,
  type UploadChatAttachment,
} from "@bigbud/contracts";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../startup/config.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { normalizeDispatchCommand } from "./Normalizer.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";

const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(WorkspacePathsLive),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "normalizer-item-" })),
  Layer.provideMerge(NodeServices.layer),
);

const normalizeAttachment = async (attachment: UploadChatAttachment) => {
  const command: ClientOrchestrationCommand = {
    type: "thread.message.submit",
    commandId: CommandId.make("cmd-item"),
    threadId: ThreadId.make("thread-1"),
    message: { messageId: MessageId.make("msg-item"), text: "see", attachments: [attachment] },
    delivery: "auto",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const result = await Effect.runPromise(
    normalizeDispatchCommand(command).pipe(
      Effect.provide(TestLayer),
      Effect.provideService(OrchestrationEngineService, {
        ensureThreadState: () =>
          Effect.succeed({
            workspaceExecutionTargetId: "local",
            modelSelection: { provider: "codex" },
          }),
      } as unknown as typeof OrchestrationEngineService.Service),
    ),
  );
  if (result.type !== "thread.message.submit") throw new Error(result.type);
  return result.message.attachments?.[0];
};

const workspaceItem = { kind: "note", id: "note-1", projectId: null } as const;

describe("normalizeDispatchCommand workspace item identity", () => {
  it("keeps note identity when a readable note is hydrated into a file", async () => {
    const config = await Effect.runPromise(
      Effect.service(ServerConfig).pipe(Effect.provide(TestLayer)),
    );
    const noteDir = path.join(config.stateDir, "notes", "global");
    await mkdir(noteDir, { recursive: true });
    const notePath = path.join(noteDir, "plan.md");
    await writeFile(notePath, "# Plan");

    const attachment = await normalizeAttachment({
      type: "path",
      name: "Plan.md",
      mimeType: "text/plain",
      sizeBytes: 0,
      path: notePath,
      entryKind: "file",
      workspaceItem,
    });
    expect(attachment).toMatchObject({ type: "file", sourcePath: notePath, workspaceItem });
  });

  it("keeps kanban card identity on an unhydrated path reference", async () => {
    const cardItem = { kind: "kanban-card", id: "card-1", projectId: "project-1" } as const;
    const attachment = await normalizeAttachment({
      type: "path",
      name: "Fix.md",
      mimeType: "text/plain",
      sizeBytes: 0,
      path: "/nonexistent/bigbud/kanban/fix.md",
      entryKind: "file",
      workspaceItem: cardItem,
    });
    expect(attachment).toMatchObject({
      type: "path",
      path: "/nonexistent/bigbud/kanban/fix.md",
      workspaceItem: cardItem,
    });
  });
});
