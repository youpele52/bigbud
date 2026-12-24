import { Effect, Layer, Ref, Context } from "effect";

export class RemoteTerminalAvailability extends Context.Service<
  RemoteTerminalAvailability,
  {
    readonly available: Effect.Effect<boolean>;
    readonly markAvailable: Effect.Effect<void>;
  }
>()("bigbud/remote-backend/TerminalAvailability") {}

export const RemoteTerminalAvailabilityLive = Layer.effect(
  RemoteTerminalAvailability,
  Effect.gen(function* () {
    const available = yield* Ref.make(false);
    return { available: Ref.get(available), markAvailable: Ref.set(available, true) };
  }),
);
