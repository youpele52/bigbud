import type { ServerTrustSshHostInput, ServerTrustSshHostResult } from "./server.sshHostTrust";
import type {
  ServerSshKeyboardInteractiveInput,
  ServerSshKeyboardInteractiveResult,
} from "./server.sshKeyboardInteractive";
import type {
  ServerApproveSshProxyCommandInput,
  ServerApproveSshProxyCommandResult,
} from "./server.sshProxyApproval";

/** In-app SSH host trust and the U26 keyboard-interactive login on the `server` native API. */
export interface SshAuthNativeApi {
  trustSshHost: (input: ServerTrustSshHostInput) => Promise<ServerTrustSshHostResult>;
  sshKeyboardInteractive: (
    input: ServerSshKeyboardInteractiveInput,
  ) => Promise<ServerSshKeyboardInteractiveResult>;
  /** U27 step 4: approve (or cancel) one SSH config command the owner will run. */
  approveSshProxyCommand: (
    input: ServerApproveSshProxyCommandInput,
  ) => Promise<ServerApproveSshProxyCommandResult>;
}
