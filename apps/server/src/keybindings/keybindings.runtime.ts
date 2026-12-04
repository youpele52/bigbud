/**
 * Keybindings runtime helpers.
 *
 * Extracted from keybindings.ts to keep the main service file focused on
 * service wiring and state management.
 *
 * @module KeybindingsRuntime
 */
import {
  KeybindingRule,
  KeybindingsConfigError,
  MAX_KEYBINDINGS_COUNT,
  type ServerConfigIssue,
} from "@bigbud/contracts";
import { Duration, Effect, FileSystem, Path, Scope, Stream } from "effect";

import { hasOverlappingShortcutContext, isSameKeybindingRule } from "./keybindings.compiler";

const LEGACY_COMMAND_PALETTE_RULE: KeybindingRule = {
  key: "mod+k",
  command: "commandPalette.toggle",
  when: "!terminalFocus",
};

const DEFAULT_COMMAND_PALETTE_RULE: KeybindingRule = {
  key: "mod+p",
  command: "commandPalette.toggle",
  when: "!terminalFocus || isMac",
};

const LEGACY_CHAT_NEW_LOCAL_RULE: KeybindingRule = {
  key: "mod+shift+n",
  command: "chat.newLocal",
  when: "!terminalFocus",
};

const DEFAULT_CHAT_NEW_LOCAL_RULE: KeybindingRule = {
  key: "mod+alt+n",
  command: "chat.newLocal",
  when: "!terminalFocus",
};

const LEGACY_OPEN_FAVORITE_EDITOR_RULE: KeybindingRule = {
  key: "mod+o",
  command: "editor.openFavorite",
  when: "!terminalFocus",
};

const DEFAULT_OPEN_FAVORITE_EDITOR_RULE: KeybindingRule = {
  key: "mod+shift+o",
  command: "editor.openFavorite",
};

const LEGACY_DUPLICATE_CHAT_NEW_RULE: KeybindingRule = {
  key: "mod+shift+o",
  command: "chat.new",
  when: "!terminalFocus",
};

const DEFAULT_PROJECT_OPEN_RULE: KeybindingRule = {
  key: "mod+o",
  command: "project.open",
  when: "!terminalFocus || isMac",
};

const FOCUSED_TERMINAL_DEFAULT_MIGRATIONS: ReadonlyArray<
  readonly [KeybindingRule, KeybindingRule]
> = [
  [
    { key: "mod+j", command: "terminal.toggle" },
    { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+b", command: "sidebar.toggle" },
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+g", command: "git.toggle", when: "!terminalFocus" },
    { key: "mod+g", command: "git.toggle", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+shift+g", command: "diff.toggle", when: "!terminalFocus" },
    { key: "mod+shift+g", command: "diff.toggle" },
  ],
  [
    { key: "mod+shift+b", command: "browser.toggle", when: "!terminalFocus" },
    { key: "mod+shift+b", command: "browser.toggle" },
  ],
  [
    { key: "mod+shift+e", command: "files.toggle", when: "!terminalFocus" },
    { key: "mod+shift+e", command: "files.toggle" },
  ],
  [
    { key: "alt+mod+b", command: "rightPanel.toggle", when: "!terminalFocus" },
    { key: "alt+mod+b", command: "rightPanel.toggle", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+t", command: "rightPanel.newTab", when: "!terminalFocus" },
    { key: "mod+t", command: "rightPanel.newTab", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+p", command: "commandPalette.toggle", when: "!terminalFocus" },
    { key: "mod+p", command: "commandPalette.toggle", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+l", command: "chat.focus", when: "!terminalFocus" },
    { key: "mod+l", command: "chat.focus", when: "!terminalFocus || isMac" },
  ],
  [
    { key: "mod+shift+n", command: "notes.toggle", when: "!terminalFocus" },
    { key: "mod+shift+n", command: "notes.toggle" },
  ],
  [
    { key: "mod+shift+s", command: "sidecar.toggle", when: "!terminalFocus" },
    { key: "mod+shift+s", command: "sidecar.toggle" },
  ],
  [
    { key: "mod+shift+t", command: "planCard.toggle", when: "!terminalFocus" },
    { key: "mod+shift+t", command: "planCard.toggle" },
  ],
  [{ key: "mod+o", command: "project.open", when: "!terminalFocus" }, DEFAULT_PROJECT_OPEN_RULE],
  [
    { key: "mod+shift+o", command: "editor.openFavorite", when: "!terminalFocus" },
    { key: "mod+shift+o", command: "editor.openFavorite" },
  ],
];

const LEGACY_TERMINAL_SPLIT_RULE: KeybindingRule = {
  key: "mod+shift+g",
  command: "terminal.split",
  when: "terminalFocus",
};

const DEFAULT_TERMINAL_SPLIT_RULE: KeybindingRule = {
  key: "mod+d",
  command: "terminal.split",
  when: "terminalFocus",
};

function migrateLegacyDefaultShortcut(rule: KeybindingRule): KeybindingRule {
  if (isSameKeybindingRule(rule, LEGACY_TERMINAL_SPLIT_RULE)) {
    return DEFAULT_TERMINAL_SPLIT_RULE;
  }
  if (isSameKeybindingRule(rule, LEGACY_COMMAND_PALETTE_RULE)) {
    return DEFAULT_COMMAND_PALETTE_RULE;
  }
  if (isSameKeybindingRule(rule, LEGACY_CHAT_NEW_LOCAL_RULE)) {
    return DEFAULT_CHAT_NEW_LOCAL_RULE;
  }
  if (isSameKeybindingRule(rule, LEGACY_OPEN_FAVORITE_EDITOR_RULE)) {
    return DEFAULT_OPEN_FAVORITE_EDITOR_RULE;
  }
  if (isSameKeybindingRule(rule, LEGACY_DUPLICATE_CHAT_NEW_RULE)) {
    return DEFAULT_PROJECT_OPEN_RULE;
  }
  return (
    FOCUSED_TERMINAL_DEFAULT_MIGRATIONS.find(([legacy]) =>
      isSameKeybindingRule(rule, legacy),
    )?.[1] ?? rule
  );
}

type SerializeWrite = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

interface RuntimeCustomKeybindingsConfig {
  readonly keybindings: readonly KeybindingRule[];
  readonly issues: readonly ServerConfigIssue[];
}

export function makeSyncDefaultKeybindingsOnStartup(input: {
  readonly serializeWrite: SerializeWrite;
  readonly keybindingsConfigPath: string;
  readonly defaultKeybindings: ReadonlyArray<KeybindingRule>;
  readonly readConfigExists: Effect.Effect<boolean, KeybindingsConfigError>;
  readonly loadRuntimeCustomKeybindingsConfig: () => Effect.Effect<
    RuntimeCustomKeybindingsConfig,
    KeybindingsConfigError
  >;
  readonly writeConfigAtomically: (
    rules: readonly KeybindingRule[],
  ) => Effect.Effect<void, KeybindingsConfigError>;
  readonly invalidateResolvedConfigCache: Effect.Effect<void, KeybindingsConfigError>;
}) {
  return input.serializeWrite(
    Effect.gen(function* () {
      const configExists = yield* input.readConfigExists;
      if (!configExists) {
        yield* input.writeConfigAtomically(input.defaultKeybindings);
        yield* input.invalidateResolvedConfigCache;
        return;
      }

      const runtimeConfig = yield* input.loadRuntimeCustomKeybindingsConfig();
      if (runtimeConfig.issues.length > 0) {
        yield* Effect.logWarning(
          "skipping startup keybindings default sync because config has issues",
          {
            path: input.keybindingsConfigPath,
            issues: runtimeConfig.issues,
          },
        );
        yield* input.invalidateResolvedConfigCache;
        return;
      }

      const customConfig = runtimeConfig.keybindings.map(migrateLegacyDefaultShortcut);
      const didMigrateDefaultShortcut = runtimeConfig.keybindings.some(
        (entry, index) => !isSameKeybindingRule(entry, customConfig[index] ?? entry),
      );
      const existingCommands = new Set(customConfig.map((entry) => entry.command));
      const missingDefaults: KeybindingRule[] = [];
      const shortcutConflictWarnings: Array<{
        defaultCommand: KeybindingRule["command"];
        conflictingCommand: KeybindingRule["command"];
        key: string;
        when: string | null;
      }> = [];

      for (const defaultRule of input.defaultKeybindings) {
        if (existingCommands.has(defaultRule.command)) {
          continue;
        }
        const conflictingEntry = customConfig.find((entry) =>
          hasOverlappingShortcutContext(entry, defaultRule),
        );
        if (conflictingEntry) {
          shortcutConflictWarnings.push({
            defaultCommand: defaultRule.command,
            conflictingCommand: conflictingEntry.command,
            key: defaultRule.key,
            when: defaultRule.when ?? null,
          });
          continue;
        }
        missingDefaults.push(defaultRule);
      }

      for (const conflict of shortcutConflictWarnings) {
        yield* Effect.logWarning("skipping default keybinding due to shortcut conflict", {
          path: input.keybindingsConfigPath,
          defaultCommand: conflict.defaultCommand,
          conflictingCommand: conflict.conflictingCommand,
          key: conflict.key,
          when: conflict.when,
          reason: "shortcut context already used by existing rule",
        });
      }

      if (missingDefaults.length === 0 && !didMigrateDefaultShortcut) {
        yield* input.invalidateResolvedConfigCache;
        return;
      }

      const matchingDefaults = input.defaultKeybindings
        .filter((defaultRule) =>
          customConfig.some((entry) => isSameKeybindingRule(entry, defaultRule)),
        )
        .map((rule) => rule.command);
      if (matchingDefaults.length > 0) {
        yield* Effect.logWarning("default keybinding rule already defined in user config", {
          path: input.keybindingsConfigPath,
          commands: matchingDefaults,
        });
      }

      const nextConfig = [...customConfig, ...missingDefaults];
      const cappedConfig =
        nextConfig.length > MAX_KEYBINDINGS_COUNT
          ? nextConfig.slice(-MAX_KEYBINDINGS_COUNT)
          : nextConfig;
      if (nextConfig.length > MAX_KEYBINDINGS_COUNT) {
        yield* Effect.logWarning("truncating keybindings config to max entries", {
          path: input.keybindingsConfigPath,
          maxEntries: MAX_KEYBINDINGS_COUNT,
        });
      }

      yield* input.writeConfigAtomically(cappedConfig);
      yield* input.invalidateResolvedConfigCache;
    }),
  );
}

export function makeStartWatcher(input: {
  readonly keybindingsConfigPath: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly watcherScope: Scope.Scope;
  readonly revalidateAndEmit: Effect.Effect<void, KeybindingsConfigError>;
}) {
  return Effect.gen(function* () {
    const keybindingsConfigDir = input.path.dirname(input.keybindingsConfigPath);
    const keybindingsConfigFile = input.path.basename(input.keybindingsConfigPath);
    const keybindingsConfigPathResolved = input.path.resolve(input.keybindingsConfigPath);

    yield* input.fileSystem.makeDirectory(keybindingsConfigDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new KeybindingsConfigError({
            configPath: input.keybindingsConfigPath,
            detail: "failed to prepare keybindings config directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = input.revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));

    // Debounce watch events so the file is fully written before we read it.
    // Editors emit multiple events per save (truncate, write, rename) and
    // `fs.watch` can fire before the content has been flushed to disk.
    const debouncedKeybindingsEvents = input.fileSystem.watch(keybindingsConfigDir).pipe(
      Stream.filter((event) => {
        return (
          event.path === keybindingsConfigFile ||
          event.path === input.keybindingsConfigPath ||
          input.path.resolve(keybindingsConfigDir, event.path) === keybindingsConfigPathResolved
        );
      }),
      Stream.debounce(Duration.millis(100)),
    );

    yield* Stream.runForEach(debouncedKeybindingsEvents, () => revalidateAndEmitSafely).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(input.watcherScope),
      Effect.asVoid,
    );
  });
}
