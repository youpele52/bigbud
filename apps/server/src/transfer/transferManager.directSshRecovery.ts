import type { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { readSshOwnerProductionOwner } from "../ssh/sshOwnerProductionRegistry.ts";
import { withProductionWorkspaceOwner } from "../ws/wsSshOwnerProduction.workspace.ts";
import {
  clearDirectSshUploadCheckpoint,
  clearTransferDirectSshUploadCheckpoints,
  listDirectSshUploadCheckpoints,
  loadDirectSshUploadCheckpoint,
  saveDirectSshUploadCheckpoint,
} from "./transferJournal.directSshUpload.ts";
import { mergeSourceEndpoints } from "./transferExecution.paths.ts";
import type { TransferManagerSchedulerDependencies } from "./transferManager.scheduler.types.ts";
import { removeDirectSshUploadStages } from "./directSsh/upload.recovery.ts";
import { removeDirectSshFolderResumeArtifacts } from "./directSsh/execution.folderResume.ts";

export function makeDirectSshUploadSchedulerDependencies(
  sql: SqlClient.SqlClient,
  runSqlEffect: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
  now: () => string,
): Pick<
  TransferManagerSchedulerDependencies,
  "loadDirectSshUpload" | "saveDirectSshUpload" | "clearDirectSshUpload" | "cancelDirectSshUploads"
> {
  return {
    loadDirectSshUpload: (transferId, entryIndex) =>
      runSqlEffect(loadDirectSshUploadCheckpoint(sql, transferId, entryIndex)),
    saveDirectSshUpload: (transferId, checkpoint) =>
      runSqlEffect(saveDirectSshUploadCheckpoint(sql, transferId, checkpoint, now())),
    clearDirectSshUpload: (transferId, entryIndex) =>
      runSqlEffect(clearDirectSshUploadCheckpoint(sql, transferId, entryIndex)),
    cancelDirectSshUploads: async (spec) => {
      const checkpoints = await runSqlEffect(listDirectSshUploadCheckpoints(sql, spec.transferId));
      const destination = spec.destination;
      const source = mergeSourceEndpoints(spec.sources);
      if (destination.kind === "workspace" && source?.kind === "local") {
        await withProductionWorkspaceOwner(
          readSshOwnerProductionOwner,
          destination.executionTargetId,
          async (owner) => {
            if (checkpoints.length > 0) {
              await removeDirectSshUploadStages(
                owner,
                destination.executionTargetId,
                destination.workspaceRoot,
                checkpoints,
              );
            }
            await removeDirectSshFolderResumeArtifacts(owner, {
              executionTargetId: destination.executionTargetId,
              workspaceRoot: destination.workspaceRoot,
              destinationParent: destination.relativePaths[0]!,
              transferId: spec.transferId,
              sourcePaths: source.paths,
            });
          },
        );
      }
      await runSqlEffect(clearTransferDirectSshUploadCheckpoints(sql, spec.transferId));
    },
  };
}
