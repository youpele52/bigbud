import type { WS_METHODS } from "@bigbud/contracts";

import type { RpcUnaryMethod } from "./wsRpcClient.types";

/** In-app SSH credentials, host trust, keyboard-interactive login and command approval. */
export interface SshAuthRpcMethods {
  readonly unlockSshKey: RpcUnaryMethod<typeof WS_METHODS.serverUnlockSshKey>;
  readonly unlockSshPassword: RpcUnaryMethod<typeof WS_METHODS.serverUnlockSshPassword>;
  readonly trustSshHost: RpcUnaryMethod<typeof WS_METHODS.serverTrustSshHost>;
  readonly sshKeyboardInteractive: RpcUnaryMethod<typeof WS_METHODS.serverSshKeyboardInteractive>;
  /** U27 step 4: approve (or cancel) one SSH config command the owner will run. */
  readonly approveSshProxyCommand: RpcUnaryMethod<typeof WS_METHODS.serverApproveSshProxyCommand>;
}
