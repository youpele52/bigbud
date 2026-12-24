import { makeWorkspaceIsolationSelection } from "../../workspace-access/WorkspaceIsolationSelection.ts";
import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Option } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeDestinationRuntime } from "../../provider/Layers/Claude/Adapter.destination.ts";
import { CopilotDestinationRuntime } from "../../provider/Layers/Copilot/Adapter.destination.ts";
import { PiDestinationRuntime } from "../../provider/Layers/Pi/Adapter.destination.ts";
import { CodexDestinationRuntime } from "../../provider/Layers/Codex/Adapter.destination.ts";
import { WorkspaceTurn } from "../../workspace-access/WorkspaceTurn.ts";
import {
  compatibleIsolation,
  type AdmissionFactory,
} from "../../workspace-access/WorkspacePrivateRuntime.ts";
import {
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";

vi.mock("../../provider/Layers/Claude/Adapter.destination.ts", async (original) => ({
  ...(await original<typeof import("../../provider/Layers/Claude/Adapter.destination.ts")>()),
  isClaudeDestinationSessionQualified: (_: string, epoch: number) => epoch === 1,
}));
vi.mock("../../provider/Layers/Copilot/Adapter.destination.ts", async (original) => ({
  ...(await original<typeof import("../../provider/Layers/Copilot/Adapter.destination.ts")>()),
  isCopilotDestinationSessionQualified: (_: string, epoch: number) => epoch === 1,
}));
vi.mock("../../provider/Layers/Pi/Adapter.destination.ts", async (original) => ({
  ...(await original<typeof import("../../provider/Layers/Pi/Adapter.destination.ts")>()),
  isPiDestinationSessionQualified: (_: string, epoch: number) => epoch === 1,
}));
const fixtures = {
  claudeAgent: {
    thread: "BIGBUD_ISOLATED_CLAUDE_THREAD_ID",
    origin: "BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN",
    endpoint: "http://127.0.0.1:8123",
    resumeCursor: { isolatedClaude: true },
    model: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
  },
  copilot: {
    thread: "BIGBUD_ISOLATED_COPILOT_THREAD_ID",
    origin: "BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL",
    endpoint: "http://127.0.0.1:8123/v1",
    resumeCursor: { isolatedCopilot: true },
    model: { provider: "copilot", model: "gpt-5.4" },
  },
  pi: {
    thread: "BIGBUD_ISOLATED_PI_THREAD_ID",
    origin: "BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN",
    endpoint: "http://127.0.0.1:8123",
    resumeCursor: { isolatedPi: true },
    model: { provider: "pi", model: "fixture-model" },
  },
} as const;
const threadId = ThreadId.make("thread-1");
const messageId = MessageId.make("private-first");
describe("private workspace turn routing", () => {
  registerProviderCommandReactorTestCleanup();
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ["claudeAgent", false],
    ["copilot", false],
    ["pi", false],
    ["claudeAgent", true],
    ["copilot", true],
    ["pi", true],
  ] as const)(
    "routes %s only to the matching per-attempt issuer (desktop=%s)",
    async (provider, desktop) => {
      const fixture = fixtures[provider];
      const { endpoint, resumeCursor } = fixture;
      vi.stubEnv(fixture.thread, desktop ? undefined : threadId);
      vi.stubEnv(fixture.origin, endpoint);
      const selection = desktop
        ? makeWorkspaceIsolationSelection({
            platform: "darwin",
            arch: "arm64",
            env: { [fixture.origin]: endpoint },
          })
        : undefined;
      if (selection) expect(selection.select(threadId, true, provider)).toBe(true);
      const prepare = vi.fn(
        ({ issue, sessionEpoch }: { issue?: AdmissionFactory; sessionEpoch: number }) => {
          const admission = issue!({
            threadId,
            sessionEpoch,
            backendId: "backend",
            grantRevision: 1,
            orchestrationTurnId: "auth",
          });
          return Effect.succeed({
            notice: "fixture-only-scope",
            turn: { admission, dispatch: vi.fn() },
          });
        },
      );
      const recorded = vi.fn();
      const h = await createHarness({
        threadModelSelection: fixture.model,
        workspaceCoordinator: {
          selection,
          directory: { getBinding: () => Effect.succeed(Option.none()) },
          prepare,
        },
        overrideProvider: (service) => ({
          ...service,
          listSessions: () =>
            service
              .listSessions()
              .pipe(
                Effect.map((sessions) =>
                  sessions.map((s) => ({ ...s, sessionEpoch: 1, resumeCursor })),
                ),
              ),
          sendTurn: (input) =>
            Effect.gen(function* () {
              const scopedRuntimes = {
                claudeAgent: yield* ClaudeDestinationRuntime,
                copilot: yield* CopilotDestinationRuntime,
                pi: yield* PiDestinationRuntime,
              };
              const runtime = scopedRuntimes[provider];
              const others = Object.entries(scopedRuntimes)
                .filter(([name]) => name !== provider)
                .map(([, value]) => value);
              const scoped = yield* WorkspaceTurn;
              const pair = { nativeThreadId: "private", nativeTurnId: "interaction" };
              const compatible = yield* compatibleIsolation(threadId, provider, {
                provider,
                resumeCursor,
              });
              const ordinary = yield* compatibleIsolation(threadId, provider, {
                provider,
                resumeCursor: { threadId },
              });
              recorded(
                runtime?.endpoint,
                others,
                yield* CodexDestinationRuntime,
                compatible,
                ordinary,
                runtime?.bind(scoped!.admission, pair),
                runtime?.bind(scoped!.admission, pair),
                scoped?.admission.native,
              );
              return yield* service.sendTurn(input);
            }),
        }),
      });
      await Effect.runPromise(
        h.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("first-choice"),
          threadId,
          message: { messageId, role: "user", text: "read /example/file", attachments: [] },
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        }),
      );
      await waitFor(
        async () =>
          !!recorded.mock.calls.length ||
          (await Effect.runPromise(h.engine.getReadModel())).threads.some(
            (t) => !!t.session?.lastError,
          ),
      );
      await h.drain();
      expect(
        (await Effect.runPromise(h.engine.getReadModel())).threads[0]?.session?.lastError,
      ).toBeNull();
      if (selection) {
        expect(selection.active(threadId)).toBe(true);
        expect(selection.providerFor(threadId)).toBe(provider);
      }
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId,
          messageId,
          sessionEpoch: 1,
          issue: expect.any(Function),
        }),
      );
      expect(recorded).toHaveBeenCalledExactlyOnceWith(
        endpoint,
        [null, null],
        null,
        true,
        false,
        true,
        false,
        { nativeThreadId: "private", nativeTurnId: "interaction" },
      );
      expect(
        await Effect.runPromise(
          compatibleIsolation(threadId, provider, { provider, resumeCursor }),
        ),
      ).toBe(false);
      vi.unstubAllEnvs();
      expect(
        await Effect.runPromise(compatibleIsolation(threadId, "codex", { provider, resumeCursor })),
      ).toBe(false);
    },
  );
});
