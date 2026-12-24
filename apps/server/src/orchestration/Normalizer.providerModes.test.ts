import { CommandId, ThreadId, type ClientOrchestrationCommand } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { buildServerProvider } from "../provider/providerSnapshot.ts";
import {
  normalizeProviderModesSetCommand,
  withValidatedCreateModeSelection,
} from "./Normalizer.providerModes.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";

const threadId = ThreadId.make("modes-thread");
const createdAt = "2026-12-21T09:00:00.000Z";
const codex = buildServerProvider({
  provider: "codex",
  enabled: true,
  checkedAt: createdAt,
  models: [],
  probe: { installed: true, version: "1.0.0", status: "ready", auth: { status: "unknown" } },
});

const run = <A, E>(
  effect: Effect.Effect<A, E, OrchestrationEngineService | ProviderRegistry>,
  live = false,
) =>
  Effect.runPromise(
    Effect.result(
      effect.pipe(
        Effect.provideService(OrchestrationEngineService, {
          getReadModel: () =>
            Effect.succeed({
              threads: [
                {
                  id: threadId,
                  session: live ? { providerName: "claudeAgent", status: "ready" } : null,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  modelSelection: { provider: live ? "claudeAgent" : "codex" },
                },
              ],
            }),
        } as unknown as typeof OrchestrationEngineService.Service),
        Effect.provideService(ProviderRegistry, {
          getProviders: Effect.succeed([
            codex,
            buildServerProvider({
              provider: "claudeAgent",
              enabled: true,
              checkedAt: createdAt,
              models: [],
              probe: {
                installed: true,
                version: "1",
                status: "ready",
                auth: { status: "unknown" },
              },
            }),
          ]),
        } as unknown as typeof ProviderRegistry.Service),
      ),
    ),
  );

describe("provider mode normalisation", () => {
  it("validates a selection and fills in the derived legacy values", async () => {
    const result = await run(
      normalizeProviderModesSetCommand({
        type: "thread.provider-modes.set",
        commandId: CommandId.make("set-modes"),
        threadId,
        selection: { permissions: { option: ":workspace" }, mode: { option: "plan" } },
        createdAt,
      }),
    );
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    expect(result.success).toMatchObject({
      type: "thread.provider-modes.set",
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
    });
  });

  it("rejects an option the provider does not publish", async () => {
    const result = await run(
      normalizeProviderModesSetCommand({
        type: "thread.provider-modes.set",
        commandId: CommandId.make("bad-modes"),
        threadId,
        selection: { permissions: { option: "root" } },
        createdAt,
      }),
    );
    expect(result._tag).toBe("Failure");
  });

  it("replaces a new thread's client legacy values with the derived ones", async () => {
    const command = {
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: "project-1",
      title: "demo",
      modelSelection: { provider: "codex", model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      providerModeSelection: { permissions: { option: ":danger-full-access" } },
      branch: null,
      worktreePath: null,
      createdAt,
    } as unknown as ClientOrchestrationCommand;
    const result = await run(withValidatedCreateModeSelection(command));
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    expect(result.success).toMatchObject({
      runtimeMode: "full-access",
      interactionMode: "default",
    });
  });
});

it("closes gates immediately but retains a confirmed selection for downgrade rollback", async () => {
  const result = await run(
    normalizeProviderModesSetCommand({
      type: "thread.provider-modes.set",
      commandId: CommandId.make("down"),
      threadId,
      createdAt,
      selection: { mode: { option: "default" } },
    }),
    true,
  );
  expect(result).toMatchObject({
    success: {
      runtimeMode: "approval-required",
      selection: { mode: { option: "bypassPermissions" } },
      pendingSelection: { mode: { option: "default" } },
    },
  });
});
