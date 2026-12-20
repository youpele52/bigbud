import { once } from "node:events";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Option, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect } from "vitest";
import { ClaudeAdapterLive } from "../provider/Layers/Claude/Adapter.ts";
import { ClaudeAdapter } from "../provider/Services/Claude/Adapter.ts";
import { ClaudeDestinationRuntime } from "../provider/Layers/Claude/Adapter.destination.ts";
import { messagesFixture } from "../provider/Layers/Claude/Adapter.destination.fixture.ts";
import { CopilotAdapterLive } from "../provider/Layers/Copilot/Adapter.ts";
import { CopilotAdapter } from "../provider/Services/Copilot/Adapter.ts";
import { CopilotDestinationRuntime } from "../provider/Layers/Copilot/Adapter.destination.ts";
import { completionsFixture } from "../provider/Layers/Copilot/Adapter.destination.fixture.ts";
import { ServerConfig } from "../startup/config.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";
import { isolatedStart, prepareWorkspaceTurn } from "./WorkspaceTurnRuntime.ts";

const binaries = {
  claudeAgent: process.env.BIGBUD_TEST_ISOLATED_CLAUDE_BINARY,
  copilot: process.env.BIGBUD_TEST_ISOLATED_COPILOT_BINARY,
};
export const privateParents = (["claudeAgent", "copilot"] as const).filter((p) => !!binaries[p]);
export const privateModel = (provider: keyof typeof binaries) => ({
  provider,
  model: provider === "claudeAgent" ? "claude-sonnet-4-6" : "gpt-5.4",
});
export const workerSettings = (enabled = true) =>
  ServerSettingsService.layerTest({
    providers: {
      codex: { binaryPath: process.env.BIGBUD_CODEX_SANDBOX_BINARY!, enabled },
      claudeAgent: { binaryPath: binaries.claudeAgent ?? "", enabled: true },
      copilot: { binaryPath: binaries.copilot ?? "", enabled: true },
    },
  });
export const runPrivateParent = Effect.fn("runPrivateParent")(function* (
  provider: keyof typeof binaries,
  coordinator: NonNullable<Parameters<typeof prepareWorkspaceTurn>[0]>,
  thread: Parameters<typeof prepareWorkspaceTurn>[1],
  recipientId: string,
  cwd: string,
  policy: string,
) {
  const claude = provider === "claudeAgent";
  const threadId = thread.id;
  const modelSelection = privateModel(provider);
  const bodies: string[] = [];
  const server = (claude ? messagesFixture : completionsFixture)(
    modelSelection.model,
    bodies,
    () => undefined,
  );
  const sql = yield* SqlClient.SqlClient;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => server.listen(0, "127.0.0.1")),
        () =>
          Effect.sync(() => {
            server.closeAllConnections();
            server.close();
          }),
      );
      if (!server.listening) yield* Effect.promise(() => once(server, "listening"));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing loopback");
      const origin = `http://127.0.0.1:${address.port}`;
      const selection = makeWorkspaceIsolationSelection({
        env: {
          BIGBUD_ISOLATED_CODEX_RESPONSES_URL: process.env.BIGBUD_ISOLATED_CODEX_RESPONSES_URL!,
          BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: origin,
          BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: `${origin}/v1`,
        },
      });
      expect(yield* selection.confirm(sql, threadId, true, provider)).toBe(true);
      if (policy !== "draft")
        expect(yield* selection.confirm(sql, recipientId, true, "codex")).toBe(true);
      else expect(selection.select(recipientId, true, "codex")).toBe(true);
      const desktop = {
        ...coordinator,
        selection,
        directory: { getBinding: () => Effect.succeed(Option.none()) },
      };
      const runtime = yield* isolatedStart(thread, provider, "approval-required", desktop);
      if (!runtime || !("issue" in runtime)) throw new Error("missing private runtime");
      return yield* Effect.gen(function* () {
        const adapter = claude ? yield* ClaudeAdapter : yield* CopilotAdapter;
        const session = yield* adapter.startSession({
          threadId,
          sessionEpoch: 1,
          runtimeMode: "approval-required",
          modelSelection,
          cwd,
        });
        const prepare = prepareWorkspaceTurn(
          desktop,
          thread,
          session,
          1,
          thread.pendingTurnStart?.messageId,
        );
        const prepared = yield* prepare;
        expect(prepared?.turn).toBeNull();
        if (policy !== "confirmed") {
          expect(prepared?.notice).toContain("No verified worker result");
          yield* adapter.stopSession(threadId);
          return prepared;
        }
        expect((yield* prepare)?.notice).not.toContain("Proposed editor correction");
        yield* adapter.sendTurn({ threadId, sessionEpoch: 1, input: prepared!.notice });
        const end = yield* adapter.streamEvents.pipe(
          Stream.filter((e) => e.type === "turn.completed"),
          Stream.runHead,
          Effect.timeout("20 seconds"),
        );
        expect(end).toMatchObject({ value: { payload: { state: "completed" } } });
        expect(bodies).toHaveLength(1);
        expect(bodies[0]).not.toMatch(
          /destination_read|destination_propose|export const fixed = false/,
        );
        yield* adapter.stopSession(threadId);
        return prepared;
      }).pipe(
        Effect.provideService(WorkspaceIsolationSelection, selection),
        Effect.provideService(ClaudeDestinationRuntime, claude ? runtime : null),
        Effect.provideService(CopilotDestinationRuntime, claude ? null : runtime),
        Effect.provide(
          Layer.merge(ClaudeAdapterLive, CopilotAdapterLive).pipe(
            Layer.provideMerge(ServerConfig.layerTest(cwd, cwd)),
            Layer.provideMerge(workerSettings()),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      );
    }),
  );
});
