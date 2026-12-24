import type { CopilotClient } from "@microsoft/copilot-sdk";
import { copilotSdk, loadCopilotSdk } from "./copilotSdk.lazy.ts";
import { makeCopilotClientOptions, makeCopilotClientSetup } from "./Adapter.types.cli.ts";
import { copilotRuntimeRoot } from "@bigbud/shared/copilotRuntime.paths";
import { acquireCopilotLease } from "@bigbud/shared/copilotRuntime.storage";
import { prepareCopilotVendorCache } from "./Runtime.vendorCache.ts";
import { startCopilotRuntimeChecked } from "./Runtime.compatibility.ts";

/** Leases precede resolution so uninstall cannot race a new probe, title request, or session. */
export async function createLeasedCopilotClient(
  input: Parameters<typeof makeCopilotClientOptions>[0],
  factory?: (options: ReturnType<typeof makeCopilotClientOptions>) => CopilotClient,
  root = copilotRuntimeRoot(),
): Promise<CopilotClient> {
  // First use loads the optional SDK; option builders below use it synchronously.
  await loadCopilotSdk();
  // Injected adapters are test doubles and never launch a managed runtime.
  if (factory) return factory(makeCopilotClientOptions(input));
  const release = await acquireCopilotLease(root);
  try {
    await prepareCopilotVendorCache(root);
    const { options, invocation } = makeCopilotClientSetup(input);
    const client = new (copilotSdk().CopilotClient)(options);
    // The SDK's implicit start from createSession/resumeSession also calls `this.start()`.
    const start = client.start.bind(client);
    client.start = () => startCopilotRuntimeChecked(start, invocation.path);
    const stop = client.stop.bind(client);
    const forceStop = client.forceStop.bind(client);
    client.stop = async () => {
      const errors = await stop();
      if (errors.length === 0) await release();
      return errors;
    };
    client.forceStop = async () => {
      await forceStop();
      await release();
    };
    return client;
  } catch (error) {
    await release();
    throw error;
  }
}
