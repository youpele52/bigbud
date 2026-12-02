import { Effect } from "effect";
import * as Path from "node:path";
import type { TransferEndpoint } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";

export class TransferWorkspaceResolveError extends Error {
  readonly _tag = "TransferWorkspaceResolveError";
}

export interface ResolvedWorkspacePath {
  readonly kind: "workspace";
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
}

/** Match RPC workspace identity against persisted project identity, then verify via its runtime. */
export function resolveRegisteredWorkspacePath(input: {
  readonly endpoint: Extract<TransferEndpoint, { kind: "workspace" }>;
  readonly projects: ProjectionProjectRepositoryShape;
  readonly runtime: WorkspaceRuntimeShape;
  readonly purpose: "source" | "destination";
}): Effect.Effect<ResolvedWorkspacePath, TransferWorkspaceResolveError> {
  const { endpoint, projects, runtime, purpose } = input;
  return projects.listAll().pipe(
    Effect.flatMap((rows) => {
      const project = rows.find(
        (row) =>
          row.deletedAt === null &&
          row.deletingAt === null &&
          row.workspaceExecutionTargetId === endpoint.executionTargetId &&
          row.workspaceRoot === endpoint.workspaceRoot,
      );
      if (!project || !Path.posix.isAbsolute(project.workspaceRoot ?? "")) {
        return Effect.fail(
          new TransferWorkspaceResolveError("Workspace is not a registered project."),
        );
      }
      const rawParts = endpoint.relativePath.split("/");
      if (
        !endpoint.relativePath ||
        endpoint.relativePath.includes("\\") ||
        endpoint.relativePath.includes("\0") ||
        Path.posix.isAbsolute(endpoint.relativePath) ||
        rawParts.includes("..") ||
        rawParts.includes("")
      ) {
        return Effect.fail(
          new TransferWorkspaceResolveError("Workspace path is outside its project."),
        );
      }
      const relativePath = Path.posix.normalize(endpoint.relativePath);
      const listingPath = purpose === "source" ? Path.posix.dirname(relativePath) : relativePath;
      return runtime.files
        .listDirectory({
          executionTargetId: endpoint.executionTargetId,
          cwd: project.workspaceRoot!,
          ...(listingPath === "." ? {} : { relativePath: listingPath }),
        })
        .pipe(
          Effect.mapError(
            () => new TransferWorkspaceResolveError("Workspace path could not be resolved."),
          ),
          Effect.flatMap((listing) => {
            if (purpose === "source" && relativePath !== ".") {
              const leaf = Path.posix.basename(relativePath);
              if (
                !listing.entries.some((entry) => entry.path === leaf && entry.nameNotUtf8 !== true)
              ) {
                return Effect.fail(
                  new TransferWorkspaceResolveError("Workspace source does not exist."),
                );
              }
            }
            return Effect.succeed({
              kind: "workspace" as const,
              executionTargetId: endpoint.executionTargetId,
              workspaceRoot: project.workspaceRoot!,
              relativePath,
            });
          }),
        );
    }),
    Effect.mapError((error) =>
      error instanceof TransferWorkspaceResolveError
        ? error
        : new TransferWorkspaceResolveError("Registered workspace lookup failed."),
    ),
  );
}
