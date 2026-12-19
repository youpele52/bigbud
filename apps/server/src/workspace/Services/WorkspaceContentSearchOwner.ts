import type {
  ProjectSearchFileContentsInput,
  ProjectSearchFileContentsResult,
} from "@bigbud/contracts/workspace/project.ts";
import { Context } from "effect";

/** Optional owner for direct SSH content search. Owner failures never trigger legacy search. */
export interface WorkspaceContentSearchOwnerShape {
  readonly searchFileContents: (
    input: ProjectSearchFileContentsInput & { executionTargetId: string },
  ) => Promise<ProjectSearchFileContentsResult>;
}

export class WorkspaceContentSearchOwner extends Context.Service<
  WorkspaceContentSearchOwner,
  WorkspaceContentSearchOwnerShape
>()("t3/workspace/Services/WorkspaceContentSearchOwner") {}
