import { lstat, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas.ts";
import type {
  WorkspaceDestinationMetadata,
  WorkspaceDestinationOwner,
  WorkspaceDestinationScope,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect } from "effect";
import { destinationPath } from "./WorkspaceDestination.paths.ts";

export interface WorkspaceDestinationProbe {
  readonly owner: WorkspaceDestinationOwner;
  readonly path: string;
  readonly scope: WorkspaceDestinationScope;
}

export type WorkspaceDestinationInspector = (
  probe: WorkspaceDestinationProbe,
) => Effect.Effect<WorkspaceDestinationMetadata, "offline" | "untrusted" | "unavailable">;

function identity(stat: BigIntStats) {
  if (!stat.ino) throw new Error("Unavailable file identity");
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

/** Discovery only. These observations cannot replace a guarded open at use. */
export const inspectLocalDestination: WorkspaceDestinationInspector = ({
  owner,
  path: requested,
  scope,
}) =>
  Effect.tryPromise({
    try: async () => {
      if (
        owner.executionTargetId !== LOCAL_EXECUTION_TARGET_ID ||
        owner.platform !== process.platform ||
        destinationPath(requested, owner.platform) !== requested
      )
        throw new Error("Invalid local path");
      let canonicalRoot = path.parse(requested).root;
      let directory = await lstat(canonicalRoot, { bigint: true });
      const parts =
        requested === canonicalRoot ? [] : requested.slice(canonicalRoot.length).split(path.sep);
      let suffix: string[] = [];
      let leafIdentity: string | null = null;
      for (const [index, part] of parts.entries()) {
        const next = path.join(canonicalRoot, part);
        const stat = await lstat(next, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (!stat) {
          suffix = parts.slice(index);
          break;
        }
        if (stat.isSymbolicLink()) throw new Error("Indirect destination");
        if (stat.isDirectory()) {
          canonicalRoot = next;
          directory = stat;
          continue;
        }
        if (scope !== "file" || index !== parts.length - 1 || !stat.isFile() || stat.nlink !== 1n) {
          throw new Error("Unsupported destination");
        }
        leafIdentity = identity(stat);
        suffix = [part];
      }
      if (
        (!suffix.length && scope === "file") ||
        (await realpath(canonicalRoot)) !== canonicalRoot ||
        identity(await lstat(canonicalRoot, { bigint: true })) !== identity(directory)
      ) {
        throw new Error("Changed or invalid root");
      }
      const rootIdentity = identity(directory);
      return {
        owner,
        scope,
        canonicalRoot,
        rootIdentity,
        suffix,
        leafIdentity: suffix.length ? leafIdentity : rootIdentity,
      };
    },
    catch: () => "unavailable" as const,
  });
