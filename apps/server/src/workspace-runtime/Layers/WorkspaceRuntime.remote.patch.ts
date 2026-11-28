/**
 * E4c patch saves through the remote agent: the shared `savePatch` on the agent's port.
 *
 * @module WorkspaceRuntime.remote.patch
 */
import { randomUUID } from "node:crypto";

import type { ProjectWriteFileInput } from "@bigbud/contracts/workspace/project.ts";

import {
  makeRemoteAgentPatchPort,
  REMOTE_AGENT_PATCH_MAX_BYTES,
  supportsRemoteAgentPatch,
} from "../../remote-agent/remoteAgentWorkspaceClient.patch.ts";
import type { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import { savePatch } from "../../workspace/WorkspaceFilePatch.save.ts";

export function saveRemoteAgentPatch(
  input: ProjectWriteFileInput,
  options: {
    readonly target: string;
    readonly resolve: (target: string) => Promise<RemoteAgentWorkspaceClient>;
    readonly open: (
      client: RemoteAgentWorkspaceClient,
      target: string,
      cwd: string,
    ) => Promise<string>;
  },
) {
  const patch = input.patch;
  return savePatch({
    input,
    relativePath: input.relativePath,
    operation: "remoteWorkspace.writeFile",
    maxBytes: REMOTE_AGENT_PATCH_MAX_BYTES,
    port: (signal) =>
      makeRemoteAgentPatchPort({
        resolve: async () => {
          const client = await options.resolve(options.target);
          // An older agent would refuse the frame; never send it, and never fall back silently.
          if (!supportsRemoteAgentPatch(client))
            throw new Error("This host's remote agent can't save this file; update the agent.");
          return client;
        },
        open: (client) => options.open(client, options.target, input.cwd),
        path: input.relativePath,
        operationId: input.operationId ?? `patch-${randomUUID()}`,
        binding: {
          baseSha256: input.expectedSha256 ?? "",
          baseSize: patch?.baseSize ?? 0,
          resultSha256: patch?.resultSha256 ?? "",
          resultSize: patch?.resultSize ?? 0,
          edits: patch?.edits ?? [],
        },
        signal,
      }),
  });
}
