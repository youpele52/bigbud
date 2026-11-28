import {
  ServerListRemoteFoldersError,
  type ServerListRemoteFoldersInput,
  type ServerListRemoteFoldersResult,
} from "@bigbud/contracts/server/server.remoteFolders";
import { Effect, Schema } from "effect";

import { sshRpcFailure } from "../ssh/sshErrorDetails.ts";
import { listProductionRemoteFolders } from "../ssh/sshOwnerProductionPicker.ts";

const isFolderError = Schema.is(ServerListRemoteFoldersError);

/** Folder listing for the remote-project picker through the Rust SSH owner; read-only. */
export const listRemoteFoldersEffect = Effect.fn("listRemoteFoldersEffect")(function* (
  input: ServerListRemoteFoldersInput,
  run: (
    input: ServerListRemoteFoldersInput,
    signal: AbortSignal,
  ) => Promise<ServerListRemoteFoldersResult> = listProductionRemoteFolders,
) {
  return yield* Effect.tryPromise({
    try: (signal) => run(input, signal),
    catch: (cause) =>
      isFolderError(cause)
        ? cause
        : new ServerListRemoteFoldersError({
            // Value-free message; the prompt challenge, key path or raw SSH output go in `ssh`.
            ...sshRpcFailure(cause, "Failed to list remote folders.", input.executionTargetId),
          }),
  });
});
