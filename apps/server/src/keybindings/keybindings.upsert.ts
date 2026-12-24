import {
  KeybindingRule,
  KeybindingsConfigError,
  MAX_KEYBINDINGS_COUNT,
  ResolvedKeybindingsConfig,
} from "@bigbud/contracts";
import { Effect } from "effect";

import {
  compileResolvedKeybindingsConfig,
  increasesOmittedInheritedDefaults,
  mergeWithDefaultKeybindings,
} from "./keybindings.compiler";
import {
  encodeEditableRules,
  validateEditableRules,
  writeSafeConfigEffect,
  type EditableKeybindingsSnapshot,
} from "./keybindings.edit";

export function makeUpsertKeybindingRule(input: {
  readonly configPath: string;
  readonly loadSource: Effect.Effect<
    Omit<EditableKeybindingsSnapshot, "defaults">,
    KeybindingsConfigError
  >;
  readonly defaultResolved: ResolvedKeybindingsConfig;
  readonly setSnapshot: (keybindings: ResolvedKeybindingsConfig) => Effect.Effect<void>;
  readonly emit: (keybindings: ResolvedKeybindingsConfig) => Effect.Effect<void>;
}) {
  return (rule: KeybindingRule): Effect.Effect<ResolvedKeybindingsConfig, KeybindingsConfigError> =>
    Effect.gen(function* () {
      const source = yield* input.loadSource;
      const nextConfig = [
        ...source.rules.filter((entry) => entry.command !== rule.command),
        ...(yield* validateEditableRules([rule], input.configPath)),
      ];
      if (
        increasesOmittedInheritedDefaults(
          input.defaultResolved,
          compileResolvedKeybindingsConfig(source.rules),
          compileResolvedKeybindingsConfig(nextConfig),
        )
      ) {
        return yield* Effect.fail(
          new KeybindingsConfigError({
            configPath: input.configPath,
            detail: `maximum ${MAX_KEYBINDINGS_COUNT} merged keybindings allowed`,
          }),
        );
      }
      if (nextConfig.length > MAX_KEYBINDINGS_COUNT) {
        return yield* Effect.fail(
          new KeybindingsConfigError({
            configPath: input.configPath,
            detail: `maximum ${MAX_KEYBINDINGS_COUNT} rules allowed`,
          }),
        );
      }
      const encoded = yield* encodeEditableRules(nextConfig).pipe(
        Effect.mapError(
          (cause) =>
            new KeybindingsConfigError({
              configPath: input.configPath,
              detail: "invalid keybindings rules",
              cause,
            }),
        ),
      );
      yield* writeSafeConfigEffect({
        configPath: input.configPath,
        expectedRevision: source.revision,
        content: encoded,
      });
      const resolved = mergeWithDefaultKeybindings(
        input.defaultResolved,
        compileResolvedKeybindingsConfig(nextConfig),
      );
      yield* input.setSnapshot(resolved);
      yield* input.emit(resolved);
      return resolved;
    });
}
