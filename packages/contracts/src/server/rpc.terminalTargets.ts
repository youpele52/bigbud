import * as Rpc from "effect/unstable/rpc/Rpc";
import * as Schema from "effect/Schema";
import { WS_METHODS } from "../constants/websocket.constant";
import { TerminalWslDistributions, TerminalWslDiscoveryError } from "../workspace/terminal.wsl";
import {
  TerminalAgentHookInstallError,
  TerminalAgentHookInstallInput,
  TerminalAgentHookInstallStatus,
  TerminalAgentHookRelayStatuses,
} from "../workspace/terminal.agentHooks";

export const WsTerminalWslDistributionsRpc = Rpc.make(WS_METHODS.terminalWslDistributions, {
  payload: Schema.Struct({}),
  success: TerminalWslDistributions,
  error: TerminalWslDiscoveryError,
});

export const WsTerminalAgentHookInstallRpc = Rpc.make(WS_METHODS.terminalAgentHookInstall, {
  payload: TerminalAgentHookInstallInput,
  success: TerminalAgentHookInstallStatus,
  error: TerminalAgentHookInstallError,
});

export const WsTerminalAgentHookRelaysRpc = Rpc.make(WS_METHODS.terminalAgentHookRelays, {
  payload: Schema.Struct({ includeConfigured: Schema.optionalKey(Schema.Boolean) }),
  success: TerminalAgentHookRelayStatuses,
});
