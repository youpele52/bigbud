import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { UploadChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { Effect, FileSystem, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  attachmentRelativePath,
  parseThreadSegmentFromAttachmentId,
} from "../attachments/attachmentStore.ts";
import { ServerConfig } from "../startup/config.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { normalizeDispatchCommand } from "./Normalizer.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";

const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(WorkspacePathsLive),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "reference-normalizer-" })),
  Layer.provideMerge(NodeServices.layer),
);
const project = {
  type: "project",
  name: "Harness Sync",
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  projectId: "project-harness",
  title: "Harness Sync",
} as const;
const thread = {
  type: "thread",
  name: "Reference",
  mimeType: "application/x-bigbud-thread-reference",
  sizeBytes: 0,
  threadId: "reference-thread",
  title: "Reference",
  watchForCompletion: true,
} as const;

function submission(attachments: ReadonlyArray<UploadChatAttachment>) {
  return {
    type: "thread.message.submit" as const,
    commandId: CommandId.make("submit-reference"),
    threadId: ThreadId.make("thread-reference"),
    message: { messageId: MessageId.make("message-reference"), text: "hello", attachments },
    delivery: "auto" as const,
    createdAt: "2026-12-21T00:00:00.000Z",
  };
}

function turnStart(attachments: ReadonlyArray<UploadChatAttachment>) {
  return {
    type: "thread.turn.start" as const,
    commandId: CommandId.make("turn-reference"),
    threadId: ThreadId.make("thread-reference"),
    message: {
      messageId: MessageId.make("message-turn"),
      role: "user" as const,
      text: "hello",
      attachments,
    },
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    createdAt: "2026-12-21T00:00:00.000Z",
  };
}

const engine = {
  ensureThreadState: () =>
    Effect.succeed({ workspaceExecutionTargetId: "local", modelSelection: { provider: "codex" } }),
} as unknown as typeof OrchestrationEngineService.Service;

function normalize(command: ReturnType<typeof submission> | ReturnType<typeof turnStart>) {
  return normalizeDispatchCommand(command).pipe(
    Effect.provideService(OrchestrationEngineService, engine),
    Effect.map((result) => {
      if (result.type !== "thread.message.submit" && result.type !== "thread.turn.start")
        throw new Error(`Unexpected command type: ${result.type}`);
      return result.message.attachments ?? [];
    }),
  );
}

describe("reference attachment normalisation", () => {
  it("keeps only project identity and stores no bytes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig;
        const upload = { ...project, path: "/client/claimed/path", host: "evil" };
        const [normalized] = yield* normalize(submission([upload as UploadChatAttachment]));
        expect(normalized).toEqual({
          type: "project",
          id: normalized!.id,
          name: "Harness Sync",
          mimeType: "application/x-bigbud-project-reference",
          sizeBytes: 0,
          projectId: "project-harness",
          title: "Harness Sync",
        });
        expect(parseThreadSegmentFromAttachmentId(normalized!.id)).toBe("thread-reference");
        expect(attachmentRelativePath(normalized!)).toBeNull();
        const stored = yield* fs
          .readDirectory(config.attachmentsDir)
          .pipe(Effect.orElseSucceed(() => []));
        expect(stored).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
    ));

  it("gives identical retries the same id and different projects different ids", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const [first] = yield* normalize(submission([project]));
        const [retry] = yield* normalize(submission([project]));
        const [other] = yield* normalize(submission([{ ...project, projectId: "project-other" }]));
        const [renamed] = yield* normalize(submission([{ ...project, title: "Renamed" }]));
        expect(retry!.id).toBe(first!.id);
        expect(other!.id).not.toBe(first!.id);
        expect(renamed!.id).not.toBe(first!.id);
      }).pipe(Effect.provide(TestLayer)),
    ));

  it("normalises projects next to threads on direct turn starts", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const normalized = yield* normalize(turnStart([thread, project]));
        expect(normalized.map((attachment) => attachment.type)).toEqual(["thread", "project"]);
        expect(normalized[0]).not.toHaveProperty("watchForCompletion");
        expect(normalized[1]).toMatchObject({ type: "project", projectId: "project-harness" });
        expect(parseThreadSegmentFromAttachmentId(normalized[1]!.id)).toBe("thread-reference");
      }).pipe(Effect.provide(TestLayer)),
    ));

  it("keeps thread watch intent on submissions", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const [normalized] = yield* normalize(submission([thread]));
        expect(normalized).toMatchObject({
          type: "thread",
          threadId: "reference-thread",
          watchForCompletion: true,
        });
      }).pipe(Effect.provide(TestLayer)),
    ));
});
