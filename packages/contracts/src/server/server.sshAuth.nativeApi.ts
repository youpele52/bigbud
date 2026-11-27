import type { ServerTrustSshHostInput, ServerTrustSshHostResult } from "./server.sshHostTrust";
import type {
  ServerSshKeyboardInteractiveInput,
  ServerSshKeyboardInteractiveResult,
} from "./server.sshKeyboardInteractive";

/** In-app SSH host trust and the U26 keyboard-interactive login on the `server` native API. */
export interface SshAuthNativeApi {
  trustSshHost: (input: ServerTrustSshHostInput) => Promise<ServerTrustSshHostResult>;
  sshKeyboardInteractive: (
    input: ServerSshKeyboardInteractiveInput,
  ) => Promise<ServerSshKeyboardInteractiveResult>;
}
