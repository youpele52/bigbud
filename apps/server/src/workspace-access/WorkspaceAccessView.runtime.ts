import type { WorkspaceAccessAnswer } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { WorkspaceAnswerContext } from "./WorkspaceAccessView.ts";

/** A pending answer can only be resumed by its owning trusted turn coordinator.
 * A client selector is not a trusted command, user event, session or provider turn. */
export class WorkspaceAccessAnswerAdmission extends Context.Service<
  WorkspaceAccessAnswerAdmission,
  {
    readonly answerContext: (
      input: WorkspaceAccessAnswer & { readonly backendId: string },
    ) => Effect.Effect<WorkspaceAnswerContext | null>;
  }
>()("@bigbud/server/workspace-access/WorkspaceAccessView.runtime/WorkspaceAccessAnswerAdmission") {}
