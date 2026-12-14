import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { ServerConfig } from "../startup/config";
import { Keybindings } from "./keybindings";
import { makeKeybindingsLayer, writeKeybindingsConfig } from "./keybindings.test-utils";

it.layer(NodeServices.layer)("keybindings reload", (it) => {
  it.effect("keeps cold-start valid entries and defaults when config has invalid entries", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        '[{"key":"mod+shift+r","command":"script.reload.run"},{"key":"mod+shift+d+o","command":"script.invalid.run"}]',
      );
      const keybindings = yield* Keybindings;
      const snapshot = yield* keybindings.loadConfigState;
      assert.isTrue(snapshot.keybindings.some((rule) => rule.command === "script.reload.run"));
      assert.isTrue(snapshot.keybindings.some((rule) => rule.command === "terminal.toggle"));
      assert.isTrue(snapshot.issues.some((issue) => issue.kind === "keybindings.invalid-entry"));
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("retains the latest snapshot on malformed and partially invalid reloads", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);
      const keybindings = yield* Keybindings;
      const upserted = yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+r",
        command: "script.reload.run",
      });

      yield* fs.writeFileString(
        keybindingsConfigPath,
        '[{"key":"mod+shift+x","command":"terminal.toggle"},{"key":"mod+shift+d+o","command":"script.invalid.run"}]',
      );
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const partial = yield* keybindings.loadConfigState;
      assert.deepEqual(partial.keybindings, upserted);
      assert.isTrue(partial.issues.some((issue) => issue.kind === "keybindings.invalid-entry"));

      yield* fs.writeFileString(keybindingsConfigPath, "{ malformed");
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const malformed = yield* keybindings.loadConfigState;
      assert.deepEqual(malformed.keybindings, upserted);
      assert.isTrue(
        malformed.issues.some((issue) => issue.kind === "keybindings.malformed-config"),
      );
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );
});
