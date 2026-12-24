import { realpathSync } from "node:fs";
import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";

import { CodexDestinationRuntime } from "../../provider/Layers/Codex/Adapter.destination.ts";
import { makeWorkspaceIsolationSelection } from "../../workspace-access/WorkspaceIsolationSelection.ts";
import { PROJECT_REACHABILITY } from "./ProviderCommandReactorSessionOps.projectContext.location.ts";
import {
  asProjectId,
  createHarness,
  makeTrackedTempDir,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";

vi.mock("../../provider/Layers/Codex/Adapter.destination.ts", async (original) => ({
  ...(await original<typeof import("../../provider/Layers/Codex/Adapter.destination.ts")>()),
  isCodexDestinationSessionQualified: (_id: string, epoch: number) => epoch === 1,
}));

const threadId = ThreadId.make("thread-1");
const droppedProjectId = asProjectId("project-dropped");

type Harness = Awaited<ReturnType<typeof createHarness>>;

/** A second, local project the user drags into thread-1's composer. */
async function createDroppedProject(harness: Harness): Promise<string> {
  const workspaceRoot = realpathSync(makeTrackedTempDir("bigbud-dropped-project-"));
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "project.create",
      commandId: CommandId.make("cmd-project-dropped"),
      projectId: droppedProjectId,
      title: "Dropped Project",
      workspaceRoot,
      defaultModelSelection: { provider: "codex", model: "gpt-5-codex" },
      createdAt: new Date().toISOString(),
    }),
  );
  return workspaceRoot;
}

/** Sends a turn with the project chip; the client label must never describe the project. */
async function sendWithDroppedProject(harness: Harness) {
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.turn.start",
      commandId: CommandId.make("cmd-turn-dropped-project"),
      threadId,
      message: {
        messageId: MessageId.make("message-dropped-project"),
        role: "user",
        text: "Look at the dropped project",
        attachments: [
          {
            type: "project",
            id: "attachment-dropped-project",
            name: "Client label",
            mimeType: "application/x-bigbud-project-reference",
            sizeBytes: 0,
            projectId: droppedProjectId,
            title: "Client label",
          },
        ],
      },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt: new Date().toISOString(),
    }),
  );
  await waitFor(() => harness.sendTurn.mock.calls.length > 0);
  await harness.drain();
  const input = (harness.sendTurn.mock.calls[0]?.[0] as { readonly input?: string } | undefined)
    ?.input;
  expect(input).toBeTypeOf("string");
  return input!;
}

describe("project references through the real send path", () => {
  registerProviderCommandReactorTestCleanup();

  it("gives the provider the server-resolved path of a readable dropped project", async () => {
    const harness = await createHarness();
    const workspaceRoot = await createDroppedProject(harness);
    const input = await sendWithDroppedProject(harness);
    expect(input).toContain("<attached_projects>");
    expect(input).toContain('## "Dropped Project"');
    expect(input).toContain(`- Project ID: "${droppedProjectId}"`);
    expect(input).toContain(`- Path on that host: ${JSON.stringify(workspaceRoot)}`);
    expect(input).toContain(`- From this thread: ${PROJECT_REACHABILITY.readable}`);
    expect(input).not.toContain("Client label");
    expect(input).not.toContain("<attached_files>");
  });

  it("never calls a dropped project readable in an isolated session", async () => {
    const selection = makeWorkspaceIsolationSelection({
      platform: "darwin",
      arch: "arm64",
      env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:1234/v1" },
    });
    expect(selection.select(threadId, true)).toBe(true);
    const recorded = vi.fn();
    const prepare = vi.fn(() => Effect.succeed({ turn: null, notice: "fixture-only-scope" }));
    const harness = await createHarness({
      workspaceCoordinator: { selection, directory: undefined, prepare },
      overrideProvider: (service) => ({
        ...service,
        listSessions: () =>
          service.listSessions().pipe(
            Effect.map((sessions) =>
              sessions.map((session) => ({
                ...session,
                sessionEpoch: 1,
                resumeCursor: { isolatedCodex: true },
              })),
            ),
          ),
        sendTurn: (sendInput) =>
          Effect.flatMap(CodexDestinationRuntime, (runtime) => {
            recorded(runtime);
            return service.sendTurn(sendInput);
          }),
      }),
    });
    const workspaceRoot = await createDroppedProject(harness);
    const input = await sendWithDroppedProject(harness);
    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ threadId }));
    expect(input).toContain("<attached_projects>");
    expect(input).toContain(`- Path on that host: ${JSON.stringify(workspaceRoot)}`);
    expect(input).toContain(`- From this thread: ${PROJECT_REACHABILITY.isolated}`);
    expect(input).toContain("Not directly readable in this isolated session");
    expect(input).not.toContain(PROJECT_REACHABILITY.readable);
  });
});
