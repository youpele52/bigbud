import { join } from "node:path";

import type { TransferExecutionRow } from "./transferJournal.ts";
import { makeResolvedTransferSpec, type ResolvedTransferSpec } from "./transferResolvedSpec.ts";

export function executionRowToResolvedSpec(
  row: TransferExecutionRow,
): ResolvedTransferSpec | undefined {
  if (
    !(["agent", "directSsh", "browserUpload"] as const).includes(
      row.kind as "agent" | "directSsh" | "browserUpload",
    ) ||
    !row.sourceRoot ||
    !row.destinationRoot
  )
    return undefined;
  const sources = row.sourceTargetId
    ? [
        {
          kind: "workspace" as const,
          executionTargetId: row.sourceTargetId,
          workspaceRoot: row.sourceRoot,
          relativePaths: row.sourcePaths,
        },
      ]
    : [{ kind: "local" as const, paths: row.sourcePaths }];
  const destination = row.destinationTargetId
    ? {
        kind: "workspace" as const,
        executionTargetId: row.destinationTargetId,
        workspaceRoot: row.destinationRoot,
        relativePaths: [row.destinationRelative ?? "."],
      }
    : {
        kind: "local" as const,
        paths: [join(row.destinationRoot, row.destinationRelative ?? ".")],
      };
  return makeResolvedTransferSpec({
    transferId: row.transferId,
    direction: row.direction,
    kind:
      row.kind === "browserUpload"
        ? "browserUpload"
        : row.kind === "directSsh"
          ? "directSsh"
          : "agent",
    ...(row.kind === "browserUpload" ? { literalOnly: true } : {}),
    sources,
    destination,
    placement: row.placement,
  });
}
