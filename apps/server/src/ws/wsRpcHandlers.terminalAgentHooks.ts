import { Effect } from "effect";
import { WS_METHODS } from "@bigbud/contracts";
import {
  TerminalAgentHookInstallError,
  type TerminalAgentHookInstallInput,
} from "@bigbud/contracts/workspace/terminal.agentHooks.ts";

import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";
import { isDirectSshExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import { observeRpcEffect } from "../observability/RpcInstrumentation";
import { terminalHookRelayStates } from "../ssh/sshOwnerProductionTerminalHooks.state.ts";
import { runTerminalHookInstall } from "../terminal/agentHooks/terminalHookInstall.ts";

/** Opt-in provider hook files; the native helper alone writes, inspects or removes them. */
export function makeWsRpcTerminalAgentHookHandlers(
  projects?: Pick<ProjectionProjectRepositoryShape, "listAll">,
) {
  return {
    [WS_METHODS.terminalAgentHookInstall]: (input: TerminalAgentHookInstallInput) =>
      observeRpcEffect(
        WS_METHODS.terminalAgentHookInstall,
        Effect.tryPromise({
          try: () => runTerminalHookInstall(input),
          catch: (cause) =>
            cause instanceof TerminalAgentHookInstallError
              ? cause
              : new TerminalAgentHookInstallError({ message: "Terminal hook install failed." }),
        }),
        { "rpc.aggregate": "terminal" },
      ),
    // Direct SSH hook relay outcomes per host, for Settings › Remote.
    [WS_METHODS.terminalAgentHookRelays]: (input: { readonly includeConfigured?: boolean }) =>
      observeRpcEffect(
        WS_METHODS.terminalAgentHookRelays,
        input.includeConfigured && projects
          ? projects.listAll().pipe(
              Effect.map((rows) =>
                terminalHookRelayStates(
                  rows
                    .filter((row) => row.deletedAt === null && row.deletingAt === null)
                    .map((row) => row.workspaceExecutionTargetId)
                    .filter((id) => isDirectSshExecutionTarget(id)),
                ),
              ),
              Effect.orDie,
            )
          : Effect.sync(() => terminalHookRelayStates()),
        { "rpc.aggregate": "terminal" },
      ),
  };
}
