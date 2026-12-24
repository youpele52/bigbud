import { WS_METHODS } from "@bigbud/contracts";

import type { WsTransport } from "./wsTransport";
import type { WsRpcClient } from "./wsRpcClient.types";

export function createTerminalRpcClient(transport: WsTransport): WsRpcClient["terminal"] {
  return {
    remoteInventory: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRemoteInventory](input)),
    remoteAttach: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRemoteAttach](input)),
    remoteDetach: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRemoteDetach](input)),
    remoteStop: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRemoteStop](input)),
    retainedShellOwners: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRetainedShellOwners](input)),
    forgetRetainedShellOwners: (input) =>
      transport.request((client) => client[WS_METHODS.terminalForgetRetainedShellOwners](input)),
    projectRetainedShellOwners: (input) =>
      transport.request((client) => client[WS_METHODS.terminalProjectRetainedShellOwners](input)),
    forgetProjectRetainedShellOwners: (input) =>
      transport.request((client) =>
        client[WS_METHODS.terminalForgetProjectRetainedShellOwners](input),
      ),

    shellProfiles: (input) =>
      transport.request((client) => client[WS_METHODS.terminalShellProfiles](input)),
    wslDistributions: () =>
      transport.request((client) => client[WS_METHODS.terminalWslDistributions]({})),
    agentHookInstall: (input) =>
      transport.request((client) => client[WS_METHODS.terminalAgentHookInstall](input)),
    agentHookRelays: () =>
      transport.request((client) =>
        client[WS_METHODS.terminalAgentHookRelays]({ includeConfigured: true }),
      ),
    snapshot: (input) => transport.request((client) => client[WS_METHODS.terminalSnapshot](input)),
    recovery: (input) => transport.request((client) => client[WS_METHODS.terminalRecovery](input)),
    open: (input) => transport.request((client) => client[WS_METHODS.terminalOpen](input)),
    write: (input) => transport.request((client) => client[WS_METHODS.terminalWrite](input)),
    resize: (input) => transport.request((client) => client[WS_METHODS.terminalResize](input)),
    clear: (input) => transport.request((client) => client[WS_METHODS.terminalClear](input)),
    restart: (input) => transport.request((client) => client[WS_METHODS.terminalRestart](input)),
    close: (input) => transport.request((client) => client[WS_METHODS.terminalClose](input)),
    // Mounted views receive output on their own scoped streams; this feed keeps only the output
    // that client-side (remote/WSL) agent detection needs, plus every lifecycle event.
    onEvent: (listener, options) =>
      transport.subscribe(
        (client) =>
          client[WS_METHODS.subscribeTerminalEvents]({
            outputScope: "legacyDetection",
            ...(options?.onInventory ? { includeInventory: true } : {}),
            ...(options?.onWork ? { includeWork: true } : {}),
            ...(options?.onLifecycle ? { includeLifecycle: true } : {}),
          }),
        (item) => {
          if (item.type === "inventory") options?.onInventory?.(item);
          else if (item.type === "workActivity") options?.onWork?.(item);
          else if (item.type === "lifecycleNotice") options?.onLifecycle?.(item);
          else listener(item);
        },
        options,
      ),
    subscribeSession: ({ acceptScreen: _ignored, ...input }, listener, options) =>
      transport.subscribe(
        (client) =>
          client[WS_METHODS.subscribeTerminalSession]({
            ...input,
            ...(options?.onScreen ? { acceptScreen: true } : {}),
          }),
        (item) => {
          if (item.type === "screen") options?.onScreen?.(item);
          else listener(item);
        },
        options,
      ),
    ackOutput: (input) =>
      transport.request((client) => client[WS_METHODS.terminalOutputAck](input)),
    search: (input) => transport.request((client) => client[WS_METHODS.terminalSearch](input)),
    view: (input) => transport.request((client) => client[WS_METHODS.terminalView](input)),
    stagePasteFile: (input) =>
      transport.request((client) => client[WS_METHODS.terminalStagePasteFile](input)),
    keepOpen: (input) => transport.request((client) => client[WS_METHODS.terminalKeepOpen](input)),
    retrySetup: (input) =>
      transport.request((client) => client[WS_METHODS.terminalRetrySetup](input)),
    closeDrainingHosts: () =>
      transport.request((client) => client[WS_METHODS.terminalCloseDrainingHosts]({})),
    commandHistoryList: (input) =>
      transport.request((client) => client[WS_METHODS.terminalCommandHistoryList](input)),
    commandHistoryRecord: (input) =>
      transport.request((client) => client[WS_METHODS.terminalCommandHistoryRecord](input)),
    commandHistoryClear: () =>
      transport.request((client) => client[WS_METHODS.terminalCommandHistoryClear]({})),
    commandSuggestionAi: (input, options) =>
      transport.request((client) => client[WS_METHODS.terminalCommandSuggestionAi](input), options),
  };
}
