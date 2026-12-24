import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { expect, vi } from "vitest";
import { Effect, Random, Stream } from "effect";

import { attachmentRelativePath } from "../../../attachments/attachmentStore.ts";
import * as providerImages from "../../../attachments/providerImages.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { ClaudeAdapter } from "../../Services/Claude/Adapter.ts";
import {
  makeDeterministicRandomService,
  makeHarness,
  readFirstPromptMessage,
  THREAD_ID,
} from "./Adapter.test.helpers.ts";

describe("ClaudeAdapter attachments", () => {
  it.effect(
    "rejects an unreadable or unsupported TIFF without starting a turn and accepts the next prompt",
    () => {
      const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-attachments-"));
      const harness = makeHarness({ baseDir });
      return Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(baseDir, { recursive: true, force: true })),
        );
        const adapter = yield* ClaudeAdapter;
        const { attachmentsDir } = yield* ServerConfig;
        const attachment = {
          type: "image" as const,
          id: "thread-claude-attachment-12345678-1234-1234-1234-123456789abc",
          name: "screenshot.tiff",
          mimeType: "image/tiff",
          sizeBytes: 4,
        };
        const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment) ?? "");
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        const input = {
          threadId,
          input: "not sent",
          attachments: [attachment],
          interactionMode: "plan" as const,
        };
        const missing = yield* Effect.flip(adapter.sendTurn(input));
        expect(missing).toMatchObject({ _tag: "ProviderAdapterRequestError", notSubmitted: true });

        // Too short to convert on any platform.
        const original = Buffer.from([0x49, 0x49, 42, 0]);
        mkdirSync(path.dirname(attachmentPath), { recursive: true });
        writeFileSync(attachmentPath, original);
        const unsupported = yield* Effect.flip(adapter.sendTurn(input));
        expect(unsupported).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          notSubmitted: true,
          issue: expect.stringMatching(/image\/tiff.*screenshot\.tiff.*PNG.*reattach/),
        });
        expect(readFileSync(attachmentPath)).toEqual(original);
        const [session] = yield* adapter.listSessions();
        assert.equal(session?.status, "ready");
        assert.isUndefined(session?.activeTurnId);
        assert.isEmpty(harness.query.setPermissionModeCalls);
        assert.isEmpty(harness.query.interruptCalls);

        // Exercise the normalized path independently of platform converter availability.
        const normalize = vi.spyOn(providerImages, "normalizeClaudeImage").mockResolvedValueOnce({
          mimeType: "image/png",
          bytes: Buffer.from([1, 2, 3, 4]),
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => normalize.mockRestore()));
        const next = yield* adapter.sendTurn({
          threadId,
          input: "next",
          attachments: [attachment],
        });
        const prompt = yield* Effect.promise(() =>
          readFirstPromptMessage(harness.getLastCreateQueryInput()),
        );
        expect(normalize).toHaveBeenCalledWith(attachment, original);
        expect(prompt?.message.content).toEqual([
          { type: "text", text: expect.stringContaining("next") },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AQIDBA==" } },
        ]);
        expect(readFileSync(attachmentPath)).toEqual(original);
        yield* adapter.stopSession(threadId);
        const events = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "session.exited"),
          Stream.runCollect,
        );
        expect(
          events
            .filter((event) => event.type.startsWith("turn."))
            .map((event) => [event.type, event.turnId]),
        ).toEqual([
          ["turn.started", next.turnId],
          ["turn.completed", next.turnId],
        ]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("embeds image attachments in Claude user messages", () => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-attachments-"));
    const harness = makeHarness({
      cwd: "/tmp/project-claude-attachments",
      baseDir,
    });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(baseDir, { recursive: true, force: true })),
      );

      const adapter = yield* ClaudeAdapter;
      const { attachmentsDir } = yield* ServerConfig;
      const attachment = {
        type: "image" as const,
        id: "thread-claude-attachment-12345678-1234-1234-1234-123456789abc",
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment) ?? "");
      mkdirSync(path.dirname(attachmentPath), { recursive: true });
      writeFileSync(attachmentPath, Uint8Array.from([1, 2, 3, 4]));

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "What's in this image?",
        attachments: [attachment],
      });

      const createInput = harness.getLastCreateQueryInput();
      const promptMessage = yield* Effect.promise(() => readFirstPromptMessage(createInput));
      assert.isDefined(promptMessage);
      expect(promptMessage?.message.content).toEqual([
        { type: "text", text: expect.stringContaining("What's in this image?") },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
});
