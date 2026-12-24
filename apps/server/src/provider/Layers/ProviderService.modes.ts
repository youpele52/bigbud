import { Effect } from "effect";
import type { ProviderAdapterRegistryShape } from "../Services/ProviderAdapterRegistry.ts";
import type { ProviderServiceShape } from "../Services/ProviderService.ts";
import type { makeUpsertSessionBinding } from "./ProviderService.sessionLifecycle.ts";

export function makeSetProviderModes(
  registry: ProviderAdapterRegistryShape,
  bind: ReturnType<typeof makeUpsertSessionBinding>,
): NonNullable<ProviderServiceShape["setProviderModes"]> {
  return Effect.fn("setProviderModes")(function* (session, modes) {
    const adapter = yield* registry.getByProvider(session.provider);
    if (!adapter.setProviderModes) return undefined;
    const updated = yield* adapter.setProviderModes(session, modes);
    if (!updated) return undefined;
    yield* bind(updated, session.threadId, {
      providerModeSelection: modes.providerModeSelection ?? null,
    }).pipe(
      Effect.onError(() =>
        adapter.setProviderModes!(updated, { runtimeMode: session.runtimeMode }).pipe(
          Effect.ignore,
        ),
      ),
    );
    return updated;
  });
}
