/**
 * `server.convertWorkspaceMode`: converts the folder of one of this backend's projects through
 * `convertBackendWorkspaceMode`. The project's threads (and other live projects on the same root
 * string) are hydrated first, so the idle check does not miss work the read-model window left
 * out. Refusals become typed errors; nothing is moved or forked.
 *
 * @module workspaceMode.convertRpc
 */
import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import {
  WorkspaceModeConvertError,
  type WorkspaceModeConvertInput,
  type WorkspaceModeConvertResult,
} from "@bigbud/contracts/server/remoteBackendManagement.ts";

import {
  ensureOrchestrationProjectState,
  ensureOrchestrationProjectThreads,
  ensureOrchestrationWorkspaceProjects,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";
import { convertBackendWorkspaceMode } from "./workspaceMode.conversion.ts";
import type { WorkspaceModeGateShape } from "./workspaceMode.gate.ts";

export interface ConvertWorkspaceModeDependencies {
  readonly engine: OrchestrationEngineShape;
  readonly gate: WorkspaceModeGateShape | undefined;
  readonly sql: SqlClient.SqlClient | undefined;
  readonly terminal: TerminalManagerShape | undefined;
}

const refuse = (code: WorkspaceModeConvertError["code"], message: string) =>
  new WorkspaceModeConvertError({ code, message });

export const convertWorkspaceModeForProject = Effect.fn("convertWorkspaceModeForProject")(
  function* (
    input: WorkspaceModeConvertInput,
    dependencies: ConvertWorkspaceModeDependencies,
  ): Effect.fn.Return<WorkspaceModeConvertResult, WorkspaceModeConvertError> {
    const { engine, gate, sql } = dependencies;
    if (!gate || !sql)
      return yield* refuse("unavailable", "Workspace mode conversion is unavailable here.");
    const project = yield* ensureOrchestrationProjectState(engine, input.projectId);
    if (!project || project.deletedAt !== null || !project.workspaceRoot)
      return yield* refuse("not-found", "This workspace has no folder bigbud can convert.");
    const workspaceRoot = project.workspaceRoot;
    const executionTargetId =
      project.workspaceExecutionTargetId ?? project.executionTargetId ?? "local";
    const siblings = yield* ensureOrchestrationWorkspaceProjects(engine, workspaceRoot);
    yield* Effect.forEach(
      [project.id, ...siblings.map((entry) => entry.id)],
      (projectId) => ensureOrchestrationProjectThreads(engine, projectId),
      { discard: true },
    );
    const readModel = yield* engine.getReadModel();
    const outcome = yield* convertBackendWorkspaceMode({
      gate,
      sql,
      terminal: dependencies.terminal,
      readModel,
      executionTargetId,
      workspaceRoot,
      targetMode: input.targetMode,
    });
    if (outcome.kind === "refused") return yield* refuse(outcome.code, outcome.reason);
    yield* Effect.logInfo("workspace mode conversion", {
      projectId: project.id,
      outcome: outcome.kind,
      mode: outcome.record.mode,
    });
    return { outcome: outcome.kind, mode: outcome.record.mode, workspaceRoot };
  },
);
