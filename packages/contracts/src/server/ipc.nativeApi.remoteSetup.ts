import type * as Install from "./server.remoteAgentInstall";
import type * as Server from "./server";
import type * as RemoteFolders from "./server.remoteFolders";
import type { RemoteHostProvidersNativeApi } from "./server.remoteHostProviders";
import type * as SshConfig from "./server.sshConfig";

/** Remote workspace setup: target check, SSH config hosts, folders and provider availability. */
export interface RemoteSetupNativeApi extends RemoteHostProvidersNativeApi {
  readonly setupTerminalHelper: (
    input: Install.ServerSetupTerminalHelperInput,
  ) => Promise<Install.ServerSetupTerminalHelperResult>;
  readonly verifyExecutionTarget: (
    input: Server.ServerVerifyExecutionTargetInput,
  ) => Promise<Server.ServerVerifyExecutionTargetResult>;
  readonly listSshConfigHosts: (
    input: SshConfig.ServerListSshConfigHostsInput,
  ) => Promise<SshConfig.ServerListSshConfigHostsResult>;
  readonly listRemoteFolders: (
    input: RemoteFolders.ServerListRemoteFoldersInput,
  ) => Promise<RemoteFolders.ServerListRemoteFoldersResult>;
}
