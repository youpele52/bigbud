import * as Context from "effect/Context";
import type { CodexDestinationAdmission } from "../codex/codexAppServerManager.destination.ts";
import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";

/** A capability passed through the server fiber, never through provider input or wire schemas. */
export interface WorkspaceTurnValue {
  readonly admission: CodexDestinationAdmission;
  readonly dispatch: CodexDestinationDispatcher;
}

export const WorkspaceTurn = Context.Reference<WorkspaceTurnValue | null>(
  "@bigbud/server/workspace-access/WorkspaceTurn",
  { defaultValue: () => null },
);
