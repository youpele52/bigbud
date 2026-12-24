import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { assertFailure } from "@effect/vitest/utils";
import { Effect, FileSystem, Layer, Logger, Option, Path, Stream } from "effect";
import { CurrentLogAnnotations } from "effect/References";

import { KeybindingCommand } from "@bigbud/contracts";
import { ServerConfig } from "../startup/config";
import { Keybindings } from "./keybindings";
import {
  makeKeybindingsLayer,
  readKeybindingsConfig,
  toDetailResult,
  writeKeybindingsConfig,
} from "./keybindings.test-utils";

it.layer(NodeServices.layer)("keybindings", (it) => {
  it.effect("upserts custom keybindings to configured path", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);

      const resolved = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));

      assert.deepEqual(persistedView, [
        { key: "mod+j", command: "terminal.toggle" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      assert.isTrue(resolved.some((entry) => entry.command === "script.run-tests.run"));
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("replaces existing custom keybinding for the same command", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
      ]);
      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [{ key: "mod+shift+r", command: "script.run-tests.run" }]);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("refuses to overwrite malformed keybindings config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const result = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(result, "expected JSON array");

      const persistedRaw = yield* fs.readFileString(keybindingsConfigPath);
      assert.equal(persistedRaw, "{ not-json");
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("reports non-array config parse errors without duplicate prefix", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        '{"key":"mod+j","command":"terminal.toggle"}',
      );

      const firstResult = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(firstResult, "expected JSON array");

      const secondResult = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(secondResult, "expected JSON array");
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("redacts invalid rule contents and parse details from logs", () => {
    const logs: string[] = [];
    const logger = Logger.make(({ message, fiber }) => {
      logs.push(`${String(message)} ${JSON.stringify(fiber.getRef(CurrentLogAnnotations))}`);
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        '[{"key":"SECRET_KEYBINDING_CONTENT","command":"invalid.command"}]',
      );
      const keybindings = yield* Keybindings;
      yield* keybindings.loadConfigState;
      const combinedLogs = logs.join(" ");
      assert.isFalse(combinedLogs.includes("SECRET_KEYBINDING_CONTENT"));
      assert.isFalse(combinedLogs.includes("invalid.command"));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeKeybindingsLayer(),
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });

  it.effect("fails when config directory is not writable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      const { dirname } = yield* Path.Path;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);
      yield* fs.chmod(dirname(keybindingsConfigPath), 0o500);

      const result = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(result, "failed to write keybindings config");

      yield* fs.chmod(dirname(keybindingsConfigPath), 0o700);

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [{ key: "mod+j", command: "terminal.toggle" }]);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("caches loaded resolved config across repeated reads", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);

      const [first, second] = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        const firstLoad = (yield* keybindings.loadConfigState).keybindings;
        const secondLoad = (yield* keybindings.loadConfigState).keybindings;
        return [firstLoad, secondLoad] as const;
      });

      assert.deepEqual(first, second);
      assert.isTrue(second.some((entry) => entry.command === "terminal.toggle"));
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("updates cached resolved config after upsert", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);

      const loadedAfterUpsert = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.loadConfigState;
        yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
        return (yield* keybindings.loadConfigState).keybindings;
      });

      assert.isTrue(loadedAfterUpsert.some((entry) => entry.command === "script.run-tests.run"));
      assert.isTrue(loadedAfterUpsert.some((entry) => entry.command === "terminal.toggle"));
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("serializes concurrent upserts to avoid lost updates", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);

      const commands = Array.from(
        { length: 20 },
        (_, index): KeybindingCommand => `script.concurrent-${index}.run`,
      );
      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* Effect.all(
          commands.map((command, index) =>
            keybindings.upsertKeybindingRule({
              key: `mod+${String.fromCharCode(97 + index)}`,
              command,
            }),
          ),
          { concurrency: "unbounded", discard: true },
        );
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedCommands = new Set(persisted.map((entry) => entry.command));
      for (const command of commands) {
        assert.isTrue(persistedCommands.has(command), `expected persisted command ${command}`);
      }
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("returns exact source revisions and replaces the complete ordered rule list", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      const original = [
        { key: "mod+j", command: "terminal.toggle", when: "terminalFocus" },
        { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus" },
      ] as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, original);
      const keybindings = yield* Keybindings;
      const snapshot = yield* keybindings.getEditableSnapshot;
      assert.deepEqual(snapshot.rules, original);
      assert.isTrue(snapshot.revision.startsWith("sha256:"));
      assert.isTrue(snapshot.defaults.length > 0);
      const replacement = [
        { key: "mod+k", command: "terminal.toggle", when: "terminalFocus" },
        original[1],
      ] as const;
      const saved = yield* keybindings.editRules({
        revision: snapshot.revision,
        rules: replacement,
      });
      assert.deepEqual(saved.rules, replacement);
      assert.deepEqual(yield* readKeybindingsConfig(keybindingsConfigPath), replacement);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("rejects stale edits and invalid or lossy whole-list replacements", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "terminal.toggle" },
      ]);
      const keybindings = yield* Keybindings;
      const initial = yield* keybindings.getEditableSnapshot;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        '[{"key":"mod+k","command":"terminal.toggle"}]',
      );
      const stale = yield* keybindings
        .editRules({ revision: initial.revision, rules: [] })
        .pipe(toDetailResult);
      assertFailure(stale, "keybindings source changed; reload before saving");
      const current = yield* keybindings.getEditableSnapshot;
      const badRule = yield* keybindings
        .editRules({
          revision: current.revision,
          rules: [{ key: "mod+k", command: "terminal.toggle", when: "terminalFocus &&" }],
        })
        .pipe(toDetailResult);
      assertFailure(badRule, "invalid shortcut or condition in rule 0");
      const lossy = yield* keybindings
        .editRules({
          revision: current.revision,
          rules: [{ key: "mod+k", command: "terminal.toggle", extra: "not supported" } as never],
        })
        .pipe(toDetailResult);
      assertFailure(lossy, "unsupported fields in rule 0");
      assert.deepEqual(yield* readKeybindingsConfig(keybindingsConfigPath), [
        { key: "mod+k", command: "terminal.toggle" },
      ]);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("opens a change subscription before a safe mutation publishes", () =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings;
      const changes = yield* keybindings.openChanges;
      const snapshot = yield* keybindings.getEditableSnapshot;
      yield* keybindings.editRules({ revision: snapshot.revision, rules: [] });
      const event = Option.getOrThrow(yield* Stream.runHead(changes));
      assert.isTrue(event.keybindings.length > 0);
      assert.deepEqual(event.issues, []);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("preserves unsupported and over-limit source during startup sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      for (const raw of [
        '[{"key":"mod+x","command":"terminal.toggle","extra":true}]',
        JSON.stringify(
          Array.from({ length: 257 }, (_, index) => ({
            key: `mod+shift+${String.fromCharCode(97 + (index % 26))}`,
            command: `script.test-${index}.run`,
          })),
        ),
      ]) {
        yield* fs.writeFileString(keybindingsConfigPath, raw);
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
        assert.equal(yield* fs.readFileString(keybindingsConfigPath), raw);
      }
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("withholds default initialization while a recovery backup is unresolved", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      const backupPath = `${keybindingsConfigPath}.crash-recovery.conflict`;
      yield* fs.writeFileString(backupPath, '[{"key":"mod+x","command":"terminal.toggle"}]');
      const keybindings = yield* Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.isFalse(yield* fs.exists(keybindingsConfigPath));
      const snapshot = yield* keybindings.getEditableSnapshot.pipe(toDetailResult);
      assertFailure(
        snapshot,
        "unresolved keybindings recovery file; compare or recover it before editing",
      );
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("distinguishes an absent source and protects external changes during writes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      const keybindings = yield* Keybindings;
      const absent = yield* keybindings.getEditableSnapshot;
      assert.equal(absent.revision, "absent");
      yield* fs.writeFileString(
        keybindingsConfigPath,
        '[{"key":"mod+x","command":"terminal.toggle"}]',
      );
      const result = yield* keybindings
        .editRules({ revision: absent.revision, rules: [] })
        .pipe(toDetailResult);
      assertFailure(result, "keybindings source changed; reload before saving");
      assert.deepEqual(yield* readKeybindingsConfig(keybindingsConfigPath), [
        { key: "mod+x", command: "terminal.toggle" },
      ]);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );
});
