import { spawnIsolatedCodex, startIsolatedCodex } from "./codexAppServerManager.isolation.spawn.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { isLocalExecutionTarget } from "../executionTargets.ts";
import type { CodexAppServerProcess } from "./codexAppServerManager.processHandle.ts";
import {
  assertSupportedCodexCliVersion,
  assertSupportedCodexCliVersionAsync,
} from "./codexVersionCheck.ts";
import {
  startRemoteCodexAppServerProcess,
  startRemoteCodexAppServerProcessAsync,
} from "./codexAppServerManager.process.remote.ts";
import { recordEarlySpawnError } from "./codexAppServerManager.process.spawnError.ts";
import { bindCodexProcessVersion } from "./codexAppServerManager.process.version.ts";
import { codexQuestionToolConfigArgs } from "./codexQuestionTool.ts";
import type { CodexAppServerStartSessionInput } from "./codexAppServerManager.types.ts";

function resolveProviderRuntimeExecutionTargetId(input: CodexAppServerStartSessionInput): string {
  return input.providerRuntimeExecutionTargetId ?? input.executionTargetId ?? "local";
}

export function startCodexAppServerProcess(
  input: CodexAppServerStartSessionInput,
  cwd: string,
): ChildProcessWithoutNullStreams {
  if (input.isolatedEndpoint !== undefined) return spawnIsolatedCodex(input, cwd);
  if (!isLocalExecutionTarget(resolveProviderRuntimeExecutionTargetId(input))) {
    return startRemoteCodexAppServerProcess({
      ...input,
      cwd,
    });
  }

  return spawnLocalCodexAppServer(
    input,
    cwd,
    assertSupportedCodexCliVersion(localVersionCheckInput(input, cwd)),
  );
}

const localVersionCheckInput = (input: CodexAppServerStartSessionInput, cwd: string) => ({
  binaryPath: input.binaryPath,
  cwd,
  ...(input.homePath ? { homePath: input.homePath } : {}),
});

function spawnLocalCodexAppServer(
  input: CodexAppServerStartSessionInput,
  cwd: string,
  version: string | undefined,
): ChildProcessWithoutNullStreams {
  return bindCodexProcessVersion(
    recordEarlySpawnError(
      spawn(
        input.binaryPath,
        ["app-server", ...(input.configArgs ?? []), ...codexQuestionToolConfigArgs(version)],
        {
          cwd,
          env: {
            ...process.env,
            ...(input.homePath ? { CODEX_HOME: input.homePath } : {}),
          },
          stdio: ["pipe", "pipe", "pipe"],
          shell: process.platform === "win32",
        },
      ),
    ),
    version,
  );
}

/**
 * Session start entry point: the remote SSH readiness and the version checks never
 * block the event loop, and an aborted `signal` stops the app-server from being
 * spawned after the check.
 */
export async function startCodexAppServerProcessAsync(
  input: CodexAppServerStartSessionInput,
  cwd: string,
  signal?: AbortSignal,
): Promise<CodexAppServerProcess> {
  // Isolated Codex may need its sandbox payload staged before it can spawn.
  if (input.isolatedEndpoint !== undefined) return startIsolatedCodex(input, cwd);
  if (!isLocalExecutionTarget(resolveProviderRuntimeExecutionTargetId(input))) {
    return startRemoteCodexAppServerProcessAsync({ ...input, cwd }, signal);
  }
  const version = await assertSupportedCodexCliVersionAsync(
    localVersionCheckInput(input, cwd),
    signal,
  );
  return spawnLocalCodexAppServer(input, cwd, version);
}
