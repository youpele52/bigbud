import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { CodexAdapter } from "../../Services/Codex/Adapter.ts";
import { makeCodexAdapterLive } from "./Adapter.ts";
import {
  FakeCodexManager,
  asThreadId,
  providerSessionDirectoryTestLayer,
} from "./Adapter.test.helpers.ts";

it.effect("sends the selected collaboration mode, else the legacy interaction mode", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "codex-modes-"));
  const manager = new FakeCodexManager();
  const layer = makeCodexAdapterLive({ manager }).pipe(
    Layer.provideMerge(ServerConfig.layerTest(root, { prefix: "codex-modes-" })),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  );
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(root, { recursive: true, force: true })),
    );
    const adapter = yield* CodexAdapter;
    const threadId = asThreadId("modes-turn");
    yield* adapter.sendTurn({
      threadId,
      input: "plan it",
      interactionMode: "plan",
      providerModeSelection: {
        mode: { option: "plan" },
        permissions: { option: ":workspace" },
      },
    });
    yield* adapter.sendTurn({ threadId, input: "legacy", interactionMode: "default" });
    yield* adapter.sendTurn({ threadId, input: "unset" });
    const sent = manager.sendTurnImpl.mock.calls.map((call) => call[0].interactionMode);
    expect(sent).toEqual(["plan", "default", undefined]);
  }).pipe(Effect.provide(layer));
});
