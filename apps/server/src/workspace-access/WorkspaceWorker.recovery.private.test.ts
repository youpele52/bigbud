import { Effect, Option } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { unrelatedId as callerId } from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import fences from "../persistence/Migrations/207_WorkspaceIsolationFences.ts";
import pins from "../persistence/Migrations/210_WorkspaceReferencePins.ts";
import piFences from "../persistence/Migrations/212_WorkspaceIsolationPiFences.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import * as Claude from "../provider/Layers/Claude/Adapter.destination.ts";
import * as Copilot from "../provider/Layers/Copilot/Adapter.destination.ts";
import * as Pi from "../provider/Layers/Pi/Adapter.destination.ts";
import { ProviderSessionDirectory } from "../provider/Services/ProviderSessionDirectory.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";
import { privateRuntime } from "./WorkspacePrivateRuntime.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { recipientId, withRecipient } from "./WorkspaceWorker.recipient.fixture.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";
import {
  db,
  emptyProjectMemory,
  endpoint,
  fixture,
  input,
} from "./WorkspaceWorker.test.helpers.ts";

const selection = () =>
  makeWorkspaceIsolationSelection({
    platform: "darwin",
    arch: "arm64",
    env: {
      BIGBUD_ISOLATED_CODEX_RESPONSES_URL: endpoint,
      BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: "http://127.0.0.1:2345",
      BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: "http://127.0.0.1:2345/v1",
      BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: "http://127.0.0.1:2346",
    },
  });
const markers = {
  claudeAgent: { isolatedClaude: true },
  copilot: { isolatedCopilot: true },
  pi: { isolatedPi: true },
} as const;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
for (const provider of ["claudeAgent", "copilot", "pi"] as const) {
  it.each(["staged", "partial", "revoked", "reserved"])(
    `recovers ${provider} recipient %s without any new worker execution`,
    async (scenario) => {
      await withRecipient(async (engine) => {
        if (provider === "claudeAgent")
          vi.spyOn(Claude, "pinClaudeWorkerParent").mockReturnValue(() => true);
        else if (provider === "copilot")
          vi.spyOn(Copilot, "pinCopilotWorkerParent").mockReturnValue(() => true);
        else vi.spyOn(Pi, "pinPiWorkerParent").mockReturnValue(() => true);
        let changed = "";
        let crash = true;
        const committed: string[] = [];
        const wrapped: OrchestrationEngineShape = {
          ...engine,
          getThread: (id, level) =>
            getOrchestrationThread(engine, id, level).pipe(
              Effect.map((t) => {
                if (!t) return t;
                if (id === callerId)
                  return {
                    ...t,
                    modelSelection:
                      changed === "parent" ? t.modelSelection : { provider, model: "private" },
                  };
                if (id === recipientId)
                  return {
                    ...t,
                    runtimeMode: "approval-required" as const,
                    ...(changed === "recipient"
                      ? { modelSelection: { provider: "codex" as const, model: "other" } }
                      : {}),
                  };
                return t;
              }),
            ),
          dispatch: (command, options) => {
            if (crash && scenario !== "partial") return Effect.die("crash before publishing");
            return engine.dispatch(command, options).pipe(
              Effect.tap(() => {
                if (command.type === "thread.activity.append")
                  committed.push(command.activity.kind);
                return crash ? Effect.die("lost recipient acknowledgement") : Effect.void;
              }),
            );
          },
        };
        const settings = ServerSettingsService.layerTest({
          providers: {
            codex: { enabled: true, binaryPath: "/fixture/codex" },
            claudeAgent: { enabled: true },
            copilot: { enabled: true },
            pi: { enabled: true },
          },
        });
        await Effect.runPromise(
          Effect.gen(function* () {
            const { sql, access, services, start, send, setup, remoteRequest } = yield* fixture;
            yield* sql`CREATE TABLE purge_jobs(status TEXT,entity_id TEXT)`;
            yield* fences;
            yield* pins;
            yield* piFences;
            const selected = selection();
            yield* selected.confirm(sql, callerId, true, provider);
            yield* selected.confirm(sql, recipientId, true, "codex");
            expect(selected.activate(callerId, provider)).toBe(true);
            const runtime = privateRuntime(
              provider,
              callerId,
              selected.endpointFor(provider)!,
              selected,
            );
            const request = input(`ask thread ${recipientId} to inspect main.ts in Target`);
            const worker = yield* setup;
            if (scenario === "reserved")
              yield* sql`CREATE TRIGGER crash BEFORE UPDATE OF started_at ON thread_assignment_slots BEGIN SELECT RAISE(ABORT,'before spawn'); END`;
            const outcome = yield* Effect.exit(
              worker
                .prepare(request, runtime.issue)
                .pipe(
                  Effect.provideService(
                    Claude.ClaudeDestinationRuntime,
                    provider === "claudeAgent" ? runtime : null,
                  ),
                  Effect.provideService(
                    Copilot.CopilotDestinationRuntime,
                    provider === "copilot" ? runtime : null,
                  ),
                  Effect.provideService(
                    Pi.PiDestinationRuntime,
                    provider === "pi" ? runtime : null,
                  ),
                ),
            );
            const runs = scenario === "reserved" ? 0 : 1;
            expect(start).toHaveBeenCalledTimes(runs);
            if (runs) expect(outcome._tag).toBe("Failure");
            else yield* sql`DROP TRIGGER crash`;
            expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toHaveLength(runs);
            const reads = remoteRequest.mock.calls.length;
            crash = false;
            const hydrated = selection();
            yield* hydrated.hydrate(sql);
            const recovery = yield* makeWorkspaceWorkerRecovery.pipe(
              Effect.provideService(MemoryStore, {
                ...emptyProjectMemory,
                read: ({ scope, projectId }) =>
                  Effect.succeed({
                    scope,
                    projectId,
                    content: changed === "memory" ? "new policy" : "",
                    updatedAt: "",
                  }),
              }),
              Effect.provideService(WorkspaceTaskAccess, access),
              Effect.provideService(WorkspaceIsolationSelection, hydrated),
              Effect.provideService(WorkspaceDestinationResolver, services.resolver),
              Effect.provideService(OrchestrationEventStore, {
                readThreadRecentUserTurnEvents: () => Effect.succeed(request.history),
              } as never),
              Effect.provideService(ProviderSessionDirectory, {
                getBinding: (id: string) =>
                  Effect.succeed(
                    id !== callerId
                      ? Option.none()
                      : Option.some({
                          threadId: callerId,
                          provider,
                          runtimeMode: "approval-required",
                          resumeCursor: changed === "binding" ? {} : markers[provider],
                        }),
                  ),
              } as never),
            );
            const caller = { backendId: "backend", threadId: callerId };
            if (scenario === "revoked")
              yield* access.revoke((yield* access.findOpen(caller))!.task);
            if (scenario === "staged") {
              for (const reason of ["parent", "recipient", "memory", "binding"]) {
                changed = reason;
                yield* recovery.run;
                expect(committed, reason).toEqual([]);
              }
              changed = "";
              vi.stubEnv("BIGBUD_DISABLE_WORKSPACE_ACCESS", "1");
              yield* recovery.run;
              vi.unstubAllEnvs();
              for (const id of [callerId, recipientId]) {
                yield* sql`DELETE FROM workspace_isolation_fences WHERE thread_id=${id}`;
                yield* recovery.run;
                expect(committed).toEqual([]);
                yield* sql`INSERT INTO workspace_isolation_fences VALUES(${id},${id === callerId ? provider : "codex"})`;
              }
            }
            yield* recovery.run;
            yield* recovery.run;
            expect(start).toHaveBeenCalledTimes(runs);
            expect(send).toHaveBeenCalledTimes(runs);
            expect(remoteRequest).toHaveBeenCalledTimes(reads);
            expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
            if (scenario === "reserved" || scenario === "revoked") {
              expect(yield* access.findOpen(caller)).toBeNull();
              expect(committed).toEqual(
                scenario === "reserved" ? ["workspace.worker.cancelled"] : [],
              );
            } else {
              expect(committed).toEqual([
                "workspace.worker.recipient-report",
                "workspace.worker.report",
              ]);
              expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
                { delivered_at: expect.any(String) },
              ]);
            }
          }).pipe(
            Effect.provideService(OrchestrationEngineService, wrapped),
            Effect.provide(settings),
            Effect.provide(db),
          ),
        );
      });
    },
  );
}
