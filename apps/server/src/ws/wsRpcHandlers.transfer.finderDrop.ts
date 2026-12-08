import { Effect } from "effect";
import * as Path from "node:path";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";
import type { TransferManagerShape } from "../transfer/TransferManager.ts";
import { TransferGrantError } from "../transfer/transferGrantAuthority.ts";
import { createTransferPublishedGrant } from "../transfer/transferPublishedGrant.ts";
import { resolvePublishedOutputLocation } from "../transfer/transferPublishedGrant.resolve.ts";
import { verifyFinderDropReceipt } from "../transfer/finderDropReceipt.verify.ts";

export function makeFinderDropRpcHandlers(input: {
  readonly manager: TransferManagerShape;
  readonly mode: string;
  readonly keyHex: string | undefined;
}) {
  const getPublishedGrant = ({
    transferId,
    destinationPath,
  }: {
    readonly transferId: string;
    readonly destinationPath: string;
  }) =>
    Effect.gen(function* () {
      if (input.mode !== "desktop" || !input.keyHex || !/^[0-9a-f]{64}$/.test(input.keyHex))
        return yield* Effect.die(
          new TransferGrantError("Native drag authorization is unavailable."),
        );
      const publication = yield* Effect.orDie(input.manager.publication(transferId));
      if (!publication)
        return yield* Effect.die(new TransferGrantError("Transfer does not exist."));
      const location = yield* Effect.orDie(
        Effect.tryPromise({
          try: () => resolvePublishedOutputLocation({ ...publication, destinationPath }),
          catch: () =>
            new TransferGrantError("Published output is not eligible for drag authorization."),
        }),
      );
      return createTransferPublishedGrant({ keyHex: input.keyHex, transferId, ...location });
    });

  const recordFinderDelivery = ({ receipt }: { readonly receipt: FinderDropReceipt }) =>
    Effect.gen(function* () {
      if (input.mode !== "desktop" || !input.keyHex || !/^[0-9a-f]{64}$/.test(input.keyHex))
        return yield* Effect.die(new TransferGrantError("Native Finder delivery is unavailable."));
      const publication = yield* Effect.orDie(input.manager.publication(receipt.transferId));
      if (!publication)
        return yield* Effect.die(new TransferGrantError("Transfer does not exist."));
      const verified = yield* Effect.orDie(
        Effect.tryPromise({
          try: () =>
            verifyFinderDropReceipt({
              receipt,
              keyHex: input.keyHex,
              snapshot: publication.snapshot,
              execution: publication.execution,
            }),
          catch: () => new TransferGrantError("Native Finder delivery could not be verified."),
        }),
      );
      if (!verified)
        return yield* Effect.die(
          new TransferGrantError("Native Finder delivery could not be verified."),
        );
      if (Path.dirname(receipt.publishedPath) !== receipt.stageRoot)
        return yield* Effect.die(new TransferGrantError("Native Finder delivery path is invalid."));
      return yield* Effect.orDie(
        input.manager.recordFinderDelivery({
          transferId: receipt.transferId,
          publishedPath: receipt.publishedPath,
          destinationPath: receipt.destinationPath,
        }),
      );
    });

  return { getPublishedGrant, recordFinderDelivery };
}
