import { Effect } from "effect";
import {
  ServerApproveSshProxyCommandError,
  type ServerApproveSshProxyCommandInput,
} from "@bigbud/contracts/server/server.sshProxyApproval";

import { approveProductionSshProxyCommand } from "../ssh/sshOwnerProductionProxyApproval.ts";

/** U27 step 4: approve (or cancel) one SSH config command the owner will run. */
export const approveSshProxyCommandEffect = Effect.fn("approveSshProxyCommandEffect")(
  (input: ServerApproveSshProxyCommandInput) =>
    Effect.tryPromise({
      try: () => approveProductionSshProxyCommand(input),
      catch: (cause) =>
        new ServerApproveSshProxyCommandError({
          message: cause instanceof Error ? cause.message : "Failed to approve the SSH command.",
          cause,
        }),
    }),
);
