import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";
import { ProviderAdapterRequestError } from "../../provider/Errors.ts";
import { failures } from "./ProviderCommandReactor.sessionRecovery.test.helpers.ts";
import { CodexDestinationRuntime } from "../../provider/Layers/Codex/Adapter.destination.ts";
import { makeWorkspaceIsolationSelection } from "../../workspace-access/WorkspaceIsolationSelection.ts";
import {
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";

vi.mock("../../provider/Layers/Codex/Adapter.destination.ts", async (original) => ({
  ...(await original<typeof import("../../provider/Layers/Codex/Adapter.destination.ts")>()),
  isCodexDestinationSessionQualified: (_id: string, epoch: number) => epoch === 1,
}));
describe("first send isolation", () => {
  registerProviderCommandReactorTestCleanup();
  it("carries the exact confirmed draft through the real reactor with its pending start sequence", async () => {
    const threadId = ThreadId.make("thread-1");
    const endpoint = "http://127.0.0.1:1234/v1";
    const selection = makeWorkspaceIsolationSelection({
      platform: "darwin",
      arch: "arm64",
      env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: endpoint },
    });
    expect(selection.select(threadId, true)).toBe(true);
    const recorded = vi.fn();
    const prepare = vi.fn(() => Effect.succeed({ turn: null, notice: "fixture-only-scope" }));
    const h = await createHarness({
      workspaceCoordinator: { selection, directory: undefined, prepare },
      overrideProvider: (service) => ({
        ...service,
        listSessions: () =>
          service.listSessions().pipe(
            Effect.map((sessions) =>
              sessions.map((s) => ({
                ...s,
                sessionEpoch: 1,
                resumeCursor: { isolatedCodex: true },
              })),
            ),
          ),
        sendTurn: (input) =>
          Effect.flatMap(CodexDestinationRuntime, (runtime) => {
            recorded(runtime);
            return service.sendTurn(input);
          }),
      }),
    });
    const messageId = MessageId.make("scoped-first");
    const commandId = CommandId.make("first-choice");
    await Effect.runPromise(
      h.engine.dispatch({
        type: "thread.turn.start",
        commandId,
        threadId,
        message: { messageId, role: "user", text: "read /example/file", attachments: [] },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      }),
    );
    await waitFor(
      async () =>
        recorded.mock.calls.length > 0 ||
        (await Effect.runPromise(h.engine.getReadModel())).threads.some(
          (t) => t.session?.lastError != null,
        ),
    );
    const state = (await Effect.runPromise(h.engine.getReadModel())).threads[0];
    expect(
      state?.session?.lastError,
      JSON.stringify({
        session: state?.session,
        active: selection.active(threadId),
        calls: h.startSession.mock.calls.length,
        prepared: prepare.mock.calls.length,
      }),
    ).toBeNull();
    await h.drain();
    expect(recorded).toHaveBeenCalledWith({ threadId, endpoint });
    const events = await Effect.runPromise(h.engine.readEventsByCommandId!(commandId));
    const start = events.find((event) => event.type === "thread.turn-start-requested");
    expect(start).toBeDefined();
    expect(prepare).toHaveBeenCalledWith({
      threadId,
      messageId,
      sessionEpoch: 1,
      sequence: start?.sequence,
    });
    expect(h.sendTurn).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.stringContaining("fixture-only-scope") }),
    );
  });
  it.each(["session-dead", "context-limit"] as const)(
    "never auto-forks or repeats private admission on %s",
    async (failureClass) => {
      const threadId = ThreadId.make("thread-1");
      const selection = makeWorkspaceIsolationSelection({
        platform: "darwin",
        arch: "arm64",
        env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:1234/v1" },
      });
      selection.select(threadId, true);
      const prepare = vi.fn(() => Effect.succeed({ turn: null, notice: "no extra scope" }));
      const sendTurn = vi.fn(() =>
        Effect.fail(
          new ProviderAdapterRequestError({
            provider: "codex",
            method: "turn/start",
            detail: "fixture",
            failureClass,
          }),
        ),
      );
      const h = await createHarness({
        workspaceCoordinator: { selection, directory: undefined, prepare },
        overrideProvider: (service) => ({
          ...service,
          sendTurn,
          listSessions: () =>
            service.listSessions().pipe(
              Effect.map((sessions) =>
                sessions.map((s) => ({
                  ...s,
                  sessionEpoch: 1,
                  resumeCursor: { isolatedCodex: true },
                })),
              ),
            ),
        }),
      });
      await Effect.runPromise(
        h.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("failed-private"),
          threadId,
          message: {
            messageId: MessageId.make("first"),
            role: "user",
            text: "read /example/file",
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        }),
      );
      await waitFor(async () => (await failures(h)).length > 0);
      await h.drain();
      expect((await failures(h))[0]?.payload).toMatchObject({ failureClass: "unsafe-to-replay" });
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(prepare).toHaveBeenCalledOnce();
      expect((await Effect.runPromise(h.engine.getReadModel())).threads).toHaveLength(1);
    },
  );
  it.each([
    "claudeAgent",
    "copilot",
    "codex",
    "pi",
    "opencodeV2",
    "devin",
    "cursor",
    "cliProxy",
    "muse",
  ] as const)("does not start an ordinary %s process for a foreign reference", async (provider) => {
    const h = await createHarness({ threadModelSelection: { provider, model: "fixture" } });
    const sending = Effect.runPromise(
      h.engine.dispatch({
        type: "thread.turn.start",
        threadId: ThreadId.make("thread-1"),
        commandId: CommandId.make("foreign-chip"),
        message: {
          messageId: MessageId.make("msg-foreign"),
          role: "user",
          text: "Read the attached file",
          attachments: [
            {
              type: "path",
              id: "test-ref",
              name: "note.md",
              entryKind: "file",
              sizeBytes: 0,
              mimeType: "text/plain",
              path: "/fixture/note.md",
              workspace: {
                kind: "path",
                hostId: "bound",
                hostLabel: "SSH · fixture",
                destinationId: "catalog:example",
              },
            },
          ],
        },
        interactionMode: "default",
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );
    if (provider === "muse") {
      await expect(sending).rejects.toThrow("does not accept attachments");
      expect(h.sendTurn).not.toHaveBeenCalled();
      expect(h.startSession).not.toHaveBeenCalled();
      return;
    }
    await sending;
    await waitFor(async () => (await failures(h)).length > 0 || h.sendTurn.mock.calls.length > 0);
    await h.drain();
    expect(h.sendTurn).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
    expect(JSON.stringify(await failures(h))).toContain("workspace reference");
  });
  it("publishes a server-authored peer result once, releases the pending start and never submits it to the caller model", async () => {
    const threadId = ThreadId.make("thread-1");
    const selection = makeWorkspaceIsolationSelection({
      platform: "darwin",
      arch: "arm64",
      env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:1234/v1" },
    });
    selection.select(threadId, true);
    const notice = "Metadata only: file size is 23 bytes. No file content was read.";
    const prepare = vi.fn(() =>
      Effect.succeed({ turn: null, peerObservation: true as const, notice }),
    );
    const h = await createHarness({
      workspaceCoordinator: { selection, directory: undefined, prepare },
      overrideProvider: (service) => ({
        ...service,
        listSessions: () =>
          service.listSessions().pipe(
            Effect.map((sessions) =>
              sessions.map((s) => ({
                ...s,
                sessionEpoch: 1,
                resumeCursor: { isolatedCodex: true },
              })),
            ),
          ),
      }),
    });
    for (const n of [1, 2]) {
      await Effect.runPromise(
        h.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make(`measure-${n}`),
          threadId,
          message: {
            messageId: MessageId.make(`measure-${n}`),
            role: "user",
            text: "ask a worker to count bytes in note.ts in Target on peer worker-one",
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        }),
      );
      await waitFor(async () => {
        const t = (await Effect.runPromise(h.engine.getReadModel())).threads[0];
        return (
          (t?.messages.some((m) => m.id === `measure-${n}`) && !t.pendingTurnStart) ||
          h.sendTurn.mock.calls.length > 0
        );
      });
      await h.drain();
      const state = (await Effect.runPromise(h.engine.getReadModel())).threads[0]!;
      expect(
        state.messages.filter((m) => m.role === "assistant" && m.text === notice),
      ).toHaveLength(n);
      expect(state.pendingTurnStart).toBeNull();
      expect(state.session?.status).toBe("ready");
      expect(h.sendTurn).not.toHaveBeenCalled();
    }
  });
});
