import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Logger } from "effect";

import { ServerConfig } from "../startup/config";
import { DEFAULT_KEYBINDINGS, Keybindings } from "./keybindings";
import { compileResolvedKeybindingsConfig } from "./keybindings.compiler";
import {
  makeKeybindingsLayer,
  readKeybindingsConfig,
  writeKeybindingsConfig,
} from "./keybindings.test-utils";

it.layer(NodeServices.layer)("keybindings", (it) => {
  it.effect("bootstraps default keybindings when config file is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      assert.isFalse(yield* fs.exists(keybindingsConfigPath));

      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(persisted, DEFAULT_KEYBINDINGS);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("ships configurable keybinding defaults", () =>
    Effect.sync(() => {
      const defaultsByCommand = new Map(
        DEFAULT_KEYBINDINGS.map((binding) => [binding.command, binding.key] as const),
      );

      for (const [command, key] of [
        ["terminal.split", "mod+d"],
        ["terminal.splitDown", "mod+shift+d"],
        ["terminal.new", "mod+n"],
        ["terminal.close", "mod+w"],
      ] as const) {
        assert.deepEqual(
          DEFAULT_KEYBINDINGS.find((rule) => rule.command === command),
          {
            key,
            command,
            when: "terminalFocus",
          },
        );
      }
      assert.equal(defaultsByCommand.get("git.toggle"), "mod+g");
      assert.deepEqual(
        DEFAULT_KEYBINDINGS.find((rule) => rule.command === "git.toggle")?.when,
        "!terminalFocus || isMac",
      );
      assert.deepEqual(
        DEFAULT_KEYBINDINGS.find((rule) => rule.command === "terminal.toggle")?.when,
        "!terminalFocus || isMac",
      );
      assert.deepEqual(
        DEFAULT_KEYBINDINGS.find((rule) => rule.command === "sidebar.toggle")?.when,
        "!terminalFocus || isMac",
      );
      assert.equal(defaultsByCommand.get("diff.toggle"), "mod+shift+g");
      assert.equal(defaultsByCommand.get("rightPanel.newTab"), "mod+t");
      assert.equal(defaultsByCommand.get("commandPalette.toggle"), "mod+p");
      assert.equal(defaultsByCommand.get("chat.focus"), "mod+l");
      assert.equal(defaultsByCommand.get("sidecar.toggle"), "mod+shift+s");
      assert.equal(defaultsByCommand.get("planCard.toggle"), "mod+shift+t");
      assert.equal(defaultsByCommand.get("thread.previous"), "mod+shift+[");
      assert.equal(defaultsByCommand.get("thread.next"), "mod+shift+]");
      assert.equal(defaultsByCommand.get("thread.jump.1"), "mod+1");
      assert.equal(defaultsByCommand.get("thread.jump.9"), "mod+9");
    }),
  );

  it.effect("uses defaults in runtime when config is malformed without overriding file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const configState = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.loadConfigState;
      });

      assert.deepEqual(
        configState.keybindings,
        compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.malformed-config",
          message: configState.issues[0]?.message ?? "",
        },
      ]);
      assert.equal(yield* fs.readFileString(keybindingsConfigPath), "{ not-json");
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("ignores invalid entries in runtime and reports them as issues", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        JSON.stringify([
          { key: "mod+j", command: "terminal.toggle" },
          { key: "mod+shift+d+o", command: "terminal.new" },
          { key: "mod+x", command: "invalid.command" },
        ]),
      );

      const configState = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        return yield* keybindings.loadConfigState;
      });

      assert.isTrue(configState.keybindings.some((entry) => entry.command === "terminal.toggle"));
      assert.isFalse(
        configState.keybindings.some((entry) => String(entry.command) === "invalid.command"),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.invalid-entry",
          index: 1,
          message: configState.issues[0]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 2,
          message: configState.issues[1]?.message ?? "",
        },
      ]);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect(
    "upserts missing default keybindings on startup without overriding existing command rules",
    () =>
      Effect.gen(function* () {
        const { keybindingsConfigPath } = yield* ServerConfig;
        yield* writeKeybindingsConfig(keybindingsConfigPath, [
          { key: "mod+shift+t", command: "terminal.toggle" },
          { key: "mod+shift+r", command: "script.run-tests.run" },
        ]);

        yield* Effect.gen(function* () {
          const keybindings = yield* Keybindings;
          yield* keybindings.syncDefaultKeybindingsOnStartup;
        });

        const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
        const byCommand = new Map(persisted.map((entry) => [entry.command, entry]));

        const persistedToggle = byCommand.get("terminal.toggle");
        assert.isNotNull(persistedToggle);
        assert.equal(persistedToggle?.key, "mod+shift+t");
        assert.isFalse(
          persisted.some((entry) => entry.command === "terminal.toggle" && entry.key === "mod+j"),
        );

        for (const defaultRule of DEFAULT_KEYBINDINGS) {
          if (defaultRule.command === "planCard.toggle") continue;
          assert.isTrue(byCommand.has(defaultRule.command), `expected ${defaultRule.command}`);
        }
        assert.isFalse(byCommand.has("planCard.toggle"));
        assert.isTrue(byCommand.has("script.run-tests.run"));
      }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("migrates the legacy command palette shortcut to mod+p on startup", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
      ]);

      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const commandPaletteRule = persisted.find(
        (entry) => entry.command === "commandPalette.toggle",
      );

      assert.deepEqual(commandPaletteRule, {
        key: "mod+p",
        command: "commandPalette.toggle",
        when: "!terminalFocus || isMac",
      });
      assert.isFalse(
        persisted.some(
          (entry) => entry.command === "commandPalette.toggle" && entry.key === "mod+k",
        ),
      );
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("migrates legacy default shortcuts that were reassigned to new commands", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+n", command: "chat.newLocal", when: "!terminalFocus" },
        { key: "mod+o", command: "editor.openFavorite", when: "!terminalFocus" },
        { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" },
      ]);

      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);

      assert.isTrue(
        persisted.some(
          (entry) =>
            entry.key === "mod+alt+n" &&
            entry.command === "chat.newLocal" &&
            entry.when === "!terminalFocus",
        ),
      );
      assert.isTrue(
        persisted.some(
          (entry) =>
            entry.key === "mod+shift+o" &&
            entry.command === "editor.openFavorite" &&
            entry.when === undefined,
        ),
      );
      assert.isTrue(
        persisted.some(
          (entry) =>
            entry.key === "mod+o" &&
            entry.command === "project.open" &&
            entry.when === "!terminalFocus || isMac",
        ),
      );
      assert.isFalse(
        persisted.some((entry) => entry.key === "mod+shift+n" && entry.command === "chat.newLocal"),
      );
      assert.isFalse(
        persisted.some((entry) => entry.key === "mod+o" && entry.command === "editor.openFavorite"),
      );
      assert.isFalse(
        persisted.some((entry) => entry.key === "mod+shift+o" && entry.command === "chat.new"),
      );
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("migrates the old focused split default while preserving custom split bindings", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+g", command: "terminal.split", when: "terminalFocus" },
        { key: "mod+shift+d", command: "terminal.split", when: "terminalFocus" },
      ]);
      const keybindings = yield* Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(
        persisted.filter((rule) => rule.command === "terminal.split"),
        [
          { key: "mod+d", command: "terminal.split", when: "terminalFocus" },
          { key: "mod+shift+d", command: "terminal.split", when: "terminalFocus" },
        ],
      );
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("migrates only unchanged focused-terminal stock defaults", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      const legacyGuards = new Map<string, string | undefined>([
        ["terminal.toggle", undefined],
        ["sidebar.toggle", undefined],
        ["git.toggle", "!terminalFocus"],
        ["diff.toggle", "!terminalFocus"],
        ["browser.toggle", "!terminalFocus"],
        ["files.toggle", "!terminalFocus"],
        ["rightPanel.toggle", "!terminalFocus"],
        ["rightPanel.newTab", "!terminalFocus"],
        ["commandPalette.toggle", "!terminalFocus"],
        ["chat.focus", "!terminalFocus"],
        ["notes.toggle", "!terminalFocus"],
        ["sidecar.toggle", "!terminalFocus"],
        ["planCard.toggle", "!terminalFocus"],
        ["project.open", "!terminalFocus"],
        ["editor.openFavorite", "!terminalFocus"],
      ]);
      const legacyDefaults = DEFAULT_KEYBINDINGS.map((rule) =>
        legacyGuards.has(rule.command) ? { ...rule, when: legacyGuards.get(rule.command) } : rule,
      );
      yield* writeKeybindingsConfig(keybindingsConfigPath, legacyDefaults);

      const keybindings = yield* Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      assert.deepEqual(yield* readKeybindingsConfig(keybindingsConfigPath), DEFAULT_KEYBINDINGS);
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("preserves custom terminal guards while syncing defaults", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      const customRules = [
        { key: "mod+shift+e", command: "files.toggle", when: "terminalFocus" },
        { key: "mod+g", command: "git.toggle", when: "terminalOpen && !terminalFocus" },
      ] as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, customRules);

      const keybindings = yield* Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      for (const rule of customRules)
        assert.isTrue(persisted.some((entry) => JSON.stringify(entry) === JSON.stringify(rule)));
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("preserves custom command palette shortcuts on startup", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+p", command: "commandPalette.toggle", when: "!terminalFocus" },
      ]);

      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const commandPaletteRule = persisted.find(
        (entry) => entry.command === "commandPalette.toggle",
      );

      assert.deepEqual(commandPaletteRule, {
        key: "mod+shift+p",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
      });
    }).pipe(Effect.provide(makeKeybindingsLayer())),
  );

  it.effect("skips conflicting default keybindings on startup and logs a detailed warning", () => {
    const messages: string[] = [];
    const logger = Logger.make(({ message }) => {
      messages.push(String(message));
    });

    return Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+j", command: "script.custom-action.run" },
      ]);

      yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.isFalse(persisted.some((entry) => entry.command === "terminal.toggle"));
      assert.isTrue(persisted.some((entry) => entry.command === "script.custom-action.run"));

      assert.isTrue(
        messages.some((message) =>
          message.includes("skipping default keybinding due to shortcut conflict"),
        ),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeKeybindingsLayer(),
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });
});
