/**
 * One attempt of a server stream on the mobile protocol client, for `MobileRpcClient`'s
 * self-healing subscriptions. Plain streams end quietly on any failure; optional streams (methods
 * an older server may not know) also report the server's unknown-tag defect, after which the
 * caller stops asking and the server's resulting close is expected.
 */
import * as Cause from "effect/Cause";
import { Effect, Exit, Stream } from "effect";

import type { MobileRpcProtocolClient } from "./mobileRpc.protocol";
import type { MobileRpcRuntime } from "./mobileRpc.requests";

export interface ProtocolStreamInput<A, E> {
  readonly open: (client: MobileRpcProtocolClient) => Stream.Stream<A, E>;
  readonly onItem: (item: A) => void;
  readonly onExit: () => void;
}

export interface OptionalProtocolStreamInput<A, E> extends ProtocolStreamInput<A, E> {
  /** The RPC tag; an `Unknown request tag: <tag>` defect means the server lacks it. */
  readonly tag: string;
  /** The server does not know `tag`; runs before `onExit`. */
  readonly onUnsupported: () => void;
}

const consume = <A, E, EC>(
  clientEffect: Effect.Effect<MobileRpcProtocolClient, EC>,
  input: ProtocolStreamInput<A, E>,
) =>
  clientEffect.pipe(
    Effect.flatMap((client) =>
      Stream.runForEach(input.open(client), (item) => Effect.sync(() => input.onItem(item))),
    ),
  );

/** Runs one attempt until it ends; failures end it quietly. Returns its cancel. */
export function runProtocolStream<A, E, EC>(
  runtime: MobileRpcRuntime,
  clientEffect: Effect.Effect<MobileRpcProtocolClient, EC>,
  input: ProtocolStreamInput<A, E>,
): () => void {
  return runtime.runCallback(
    consume(clientEffect, input).pipe(
      Effect.catch(() => Effect.void),
      Effect.ensuring(Effect.sync(input.onExit)),
    ),
  );
}

export const isUnknownRequestTagCause = <E>(cause: Cause.Cause<E>, tag: string): boolean =>
  cause.reasons.some(
    (reason) => Cause.isDieReason(reason) && reason.defect === `Unknown request tag: ${tag}`,
  );

/** Like {@link runProtocolStream}; `markExpectedClose` runs when the server lacks the method. */
export function runOptionalProtocolStream<A, E, EC>(
  runtime: MobileRpcRuntime,
  clientEffect: Effect.Effect<MobileRpcProtocolClient, EC>,
  input: OptionalProtocolStreamInput<A, E>,
  markExpectedClose: () => void,
): () => void {
  return runtime.runCallback(consume(clientEffect, input), {
    onExit: (exit) => {
      if (Exit.isFailure(exit) && isUnknownRequestTagCause(exit.cause, input.tag)) {
        markExpectedClose();
        input.onUnsupported();
      }
      input.onExit();
    },
  });
}
