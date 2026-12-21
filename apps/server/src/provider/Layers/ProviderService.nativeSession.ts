import { Effect, Option } from "effect";

import type { ProviderAdapterRegistryShape } from "../Services/ProviderAdapterRegistry.ts";
import type { ProviderServiceShape } from "../Services/ProviderService.ts";
import type { ProviderSessionDirectoryShape } from "../Services/ProviderSessionDirectory.ts";

/**
 * Thread deletion hook: hands the thread's persisted resume cursor to its adapter's optional
 * `deleteNativeSession`. Run after the session is stopped; any failure is logged, never fatal.
 */
export function makeDeleteNativeSession(
  registry: ProviderAdapterRegistryShape,
  directory: ProviderSessionDirectoryShape,
): NonNullable<ProviderServiceShape["deleteNativeSession"]> {
  return Effect.fn("deleteNativeSession")(
    function* (input) {
      const binding = yield* directory.getBinding(input.threadId);
      if (Option.isNone(binding) || binding.value.resumeCursor == null) return;
      const adapter = yield* registry.getByProvider(binding.value.provider);
      if (!adapter.deleteNativeSession) return;
      yield* adapter.deleteNativeSession({
        threadId: input.threadId,
        resumeCursor: binding.value.resumeCursor,
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not delete the provider's native session.", { cause }),
    ),
  );
}
