import { Effect, Option } from "effect";
import type { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import { selectTransferRoute } from "../transfer/transferCapability.ts";
import { readSshOwnerProductionOwner } from "../ssh/sshOwnerProductionRegistry.ts";
import { TransferGrantError } from "../transfer/transferGrantAuthority.ts";
import { withProductionWorkspaceOwner } from "./wsSshOwnerProduction.workspace.ts";

export const selectTransferRpcRoute = (
  input: TransferStartInput,
  targetId: string,
  proxy: Option.Option<RemoteAgentTransferProxyShape>,
) =>
  Effect.tryPromise({
    try: async () => {
      let transferDeltaVersion: number | undefined;
      if (Option.isSome(proxy)) {
        try {
          const dedicated = await proxy.value.openDedicated(targetId);
          try {
            transferDeltaVersion = dedicated.hello.capabilities.find(
              (capability) => capability.name === "transfer.delta",
            )?.major;
          } finally {
            await dedicated.close();
          }
        } catch {
          // An unavailable agent route may still use the production SSH owner.
        }
      }
      const ownerAvailable = readSshOwnerProductionOwner() !== undefined;
      const route = selectTransferRoute({
        sources: input.sources,
        destination: input.destination,
        placement: input.placement,
        targetCapabilities: new Map([
          [
            targetId,
            {
              ...(transferDeltaVersion === undefined ? {} : { transferDeltaVersion }),
              directSshAvailable: ownerAvailable,
            },
          ],
        ]),
      });
      if (route.kind === "unsupported" && input.placement === "tree" && !ownerAvailable) {
        throw new Error("No live production SSH owner is available for Direct SSH transfer.");
      }
      if (route.kind === "directSsh") {
        await withProductionWorkspaceOwner(
          readSshOwnerProductionOwner,
          targetId,
          async () => undefined,
        );
      }
      return route;
    },
    catch: (cause) =>
      new TransferGrantError(
        cause instanceof Error && cause.message
          ? `Direct SSH owner is unavailable: ${cause.message}`
          : "Direct SSH owner is unavailable.",
      ),
  });
