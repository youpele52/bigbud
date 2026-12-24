import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@bigbud/contracts";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import { activeCopilotLeases, withCopilotRuntimeLock } from "@bigbud/shared/copilotRuntime.storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cause, Effect, Layer } from "effect";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { setThreadOrchestrationToolDispatcher } from "../../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { formatProviderServiceCauseDetail } from "../../../orchestration/Layers/ProviderCommandReactorHelpers.ts";
import { ProviderAdapterProcessError } from "../../Errors.ts";
import { CopilotAdapter } from "../../Services/Copilot/Adapter.ts";
import { makeCopilotAdapterLive } from "./Adapter.ts";
import { copilotCompatibility, resetCopilotCompatibility } from "./Runtime.compatibility.ts";

const MISMATCH = "SDK protocol version mismatch: SDK supports versions 3-3, but server reports 4.";
const control = vi.hoisted(() => ({ root: "", starts: 0 }));
// Only the SDK client is faked; the real leased client wrapper classifies its start.
vi.mock("./copilotSdk.lazy.ts", async () => {
  const sdk = await import("@microsoft/copilot-sdk");
  const fake = {
    ...sdk,
    CopilotClient: class {
      async start() {
        control.starts++;
        throw new Error(MISMATCH);
      }
      // Mirrors SDK client.js: createSession/resumeSession auto-start via `this.start()`.
      async createSession() {
        await this.start();
        return {};
      }
      async stop() {
        return [];
      }
      async forceStop() {}
    },
  };
  return { copilotSdk: () => fake, loadCopilotSdk: async () => fake };
});
// Keeps leases and the vendor cache out of the real per-user runtime directory.
vi.mock("@bigbud/shared/copilotRuntime.paths", async (original) => ({
  ...(await original<typeof import("@bigbud/shared/copilotRuntime.paths")>()),
  copilotRuntimeRoot: () => control.root,
}));

afterEach(async () => {
  setThreadOrchestrationToolDispatcher(null);
  resetCopilotCompatibility();
  control.starts = 0;
  if (control.root) await rm(control.root, { recursive: true, force: true });
  control.root = "";
});

describe("CopilotAdapter incompatible runtime", () => {
  it("reports the shared incompatible message, not the raw protocol text, when a session start fails", async () => {
    control.root = await mkdtemp(Path.join(tmpdir(), "copilot-session-compat-"));
    const binaryPath = Path.join(control.root, "copilot");
    await writeFile(binaryPath, "#!/bin/sh\n", { mode: 0o755 });
    // createSession is only reached once orchestration tools are available.
    setThreadOrchestrationToolDispatcher({} as never);
    const layer = makeCopilotAdapterLive().pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/copilot-compat-test", "/tmp")),
      Layer.provideMerge(
        ServerSettingsService.layerTest({ providers: { copilot: { binaryPath } } }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    const result = await Effect.gen(function* () {
      const adapter = yield* CopilotAdapter;
      return yield* adapter
        .startSession({
          threadId: ThreadId.make("thread-copilot-incompatible"),
          provider: "copilot",
          runtimeMode: "approval-required",
        })
        .pipe(Effect.result);
    }).pipe(Effect.provide(layer), Effect.runPromise);

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") return;
    const error = result.failure;
    expect(error).toBeInstanceOf(ProviderAdapterProcessError);
    expect((error as ProviderAdapterProcessError).detail).toBe(INCOMPATIBLE_COPILOT_MESSAGE);
    // The thread/session error shown to the user is the adapter error detail.
    const detail = formatProviderServiceCauseDetail(Cause.fail(error));
    expect(detail).toBe(INCOMPATIBLE_COPILOT_MESSAGE);
    expect(detail).not.toContain("protocol");
    expect(control.starts).toBe(1);
    expect(copilotCompatibility(binaryPath)).toBe("incompatible");
    // The failed start stops the client, which releases its runtime lease.
    expect(
      await withCopilotRuntimeLock(control.root, () => activeCopilotLeases(control.root)),
    ).toBe(0);
  });
});
