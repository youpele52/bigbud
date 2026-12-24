import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { newThreadProviderModes } from "@bigbud/shared/providerModes";
import { buildServerProvider } from "../provider/providerSnapshot.ts";
import { ServerConfig } from "../startup/config";
import { ServerSettingsLive, ServerSettingsService } from "./serverSettings";

const providers = (["claudeAgent", "pi", "codex"] as const).map((provider) =>
  buildServerProvider({
    provider,
    enabled: true,
    checkedAt: new Date().toISOString(),
    models: [],
    probe: { installed: true, version: "1", status: "ready", auth: { status: "authenticated" } },
  }),
);
it.layer(NodeServices.layer)("agent access defaults", (it) => {
  it.effect("reloads saved access and independent overrides across service restarts", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        expect((yield* service.getSettings).defaultAgentAccess).toBe("full-access");
        yield* service.updateSettings({
          defaultAgentAccess: "approval-required",
          providerModeDefaults: { claudeAgent: [{ group: "mode", option: "acceptEdits" }] },
        });
        yield* service.updateSettings({
          providerModeDefaults: { pi: [{ group: "access", option: "full-access" }] },
        });
      }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
      yield* Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const config = { providers, settings: yield* service.getSettings };
        expect(newThreadProviderModes("claudeAgent", config)).toMatchObject({
          runtimeMode: "auto-accept-edits",
        });
        expect(newThreadProviderModes("pi", config).runtimeMode).toBe("full-access");
        expect(newThreadProviderModes("codex", config).runtimeMode).toBe("approval-required");
        yield* service.updateSettings({ providerModeDefaults: { pi: null } });
      }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
      const settings = yield* Effect.gen(function* () {
        return yield* (yield* ServerSettingsService).getSettings;
      }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
      expect(newThreadProviderModes("pi", { settings, providers }).runtimeMode).toBe(
        "approval-required",
      );
      expect(newThreadProviderModes("claudeAgent", { settings, providers }).runtimeMode).toBe(
        "auto-accept-edits",
      );
    }).pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "bigbud-agent-defaults-" })),
    ),
  );
});
