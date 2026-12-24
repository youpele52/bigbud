import {
  KeybindingRule,
  KeybindingsConfig,
  KeybindingsConfigError,
  MAX_KEYBINDINGS_COUNT,
  type ServerConfigIssue,
} from "@bigbud/contracts";
import { fromLenientJson } from "@bigbud/shared/schemaJson";
import { Effect, type FileSystem, type Path, Schema, SchemaGetter } from "effect";

import { ResolvedKeybindingFromConfig } from "./keybindings.compiler";
import { hasKeybindingsRecoveryFile, writeSafeConfigEffect } from "./keybindings.edit";

const RawKeybindingsEntries = fromLenientJson(Schema.Array(Schema.Unknown));
const KeybindingsConfigJson = Schema.fromJsonString(KeybindingsConfig);
const PrettyJsonString = SchemaGetter.parseJson<string>().pipe(
  SchemaGetter.compose(SchemaGetter.stringifyJson({ space: 2 })),
);
const KeybindingsConfigPrettyJson = KeybindingsConfigJson.pipe(
  Schema.encode({
    decode: PrettyJsonString,
    encode: PrettyJsonString,
  }),
);

function trimIssueMessage(message: string): string {
  const trimmed = message.trim();
  return trimmed.length > 0 ? trimmed : "Invalid keybindings configuration.";
}

function malformedConfigIssue(detail: string): ServerConfigIssue {
  return {
    kind: "keybindings.malformed-config",
    message: trimIssueMessage(detail),
  };
}

function invalidEntryIssue(index: number, detail: string): ServerConfigIssue {
  return {
    kind: "keybindings.invalid-entry",
    index,
    message: trimIssueMessage(detail),
  };
}

export interface RuntimeCustomKeybindingsConfig {
  readonly keybindings: readonly KeybindingRule[];
  readonly issues: readonly ServerConfigIssue[];
  readonly source: string | undefined;
}

export function makeReadConfigExists(
  fs: FileSystem.FileSystem,
  keybindingsConfigPath: string,
): Effect.Effect<boolean, KeybindingsConfigError> {
  return fs.exists(keybindingsConfigPath).pipe(
    Effect.mapError(
      (cause) =>
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "failed to access keybindings config",
          cause,
        }),
    ),
  );
}

export function makeReadRawConfig(
  fs: FileSystem.FileSystem,
  keybindingsConfigPath: string,
): Effect.Effect<string, KeybindingsConfigError> {
  return fs.readFileString(keybindingsConfigPath).pipe(
    Effect.mapError(
      (cause) =>
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "failed to read keybindings config",
          cause,
        }),
    ),
  );
}

export function makeLoadRuntimeCustomKeybindingsConfig(input: {
  readonly keybindingsConfigPath: string;
  readonly readConfigExists: Effect.Effect<boolean, KeybindingsConfigError>;
  readonly readRawConfig: Effect.Effect<string, KeybindingsConfigError>;
}) {
  return Effect.fn(function* (): Effect.fn.Return<
    RuntimeCustomKeybindingsConfig,
    KeybindingsConfigError
  > {
    const hasRecoveryFile = yield* hasKeybindingsRecoveryFile(input.keybindingsConfigPath);
    if (!(yield* input.readConfigExists)) {
      return {
        keybindings: [],
        issues: hasRecoveryFile
          ? [malformedConfigIssue("unresolved keybindings recovery file")]
          : [],
        source: undefined,
      };
    }

    const rawConfig = yield* input.readRawConfig;
    const decodedEntries = Schema.decodeUnknownExit(RawKeybindingsEntries)(rawConfig);
    if (decodedEntries._tag === "Failure") {
      const detail = "Expected a JSON array of keybinding rules.";
      return {
        keybindings: [],
        issues: [
          malformedConfigIssue(detail),
          ...(hasRecoveryFile
            ? [malformedConfigIssue("unresolved keybindings recovery file")]
            : []),
        ],
        source: rawConfig,
      };
    }

    const keybindings: KeybindingRule[] = [];
    const issues: ServerConfigIssue[] = hasRecoveryFile
      ? [malformedConfigIssue("unresolved keybindings recovery file")]
      : [];
    if (decodedEntries.value.length > MAX_KEYBINDINGS_COUNT) {
      issues.push(
        invalidEntryIssue(MAX_KEYBINDINGS_COUNT, `maximum ${MAX_KEYBINDINGS_COUNT} rules allowed`),
      );
    }
    for (const [index, entry] of decodedEntries.value.entries()) {
      if (
        entry === null ||
        typeof entry !== "object" ||
        Object.keys(entry).some((key) => !["key", "command", "when"].includes(key))
      ) {
        issues.push(invalidEntryIssue(index, "unsupported fields in keybinding entry"));
        continue;
      }
      const decodedRule = Schema.decodeUnknownExit(KeybindingRule)(entry);
      if (decodedRule._tag === "Failure") {
        const detail = "Invalid shortcut, command or condition field.";
        issues.push(invalidEntryIssue(index, detail));
        yield* Effect.logWarning("ignoring invalid keybinding entry", {
          path: input.keybindingsConfigPath,
          index,
        });
        continue;
      }

      const resolvedRule = Schema.decodeExit(ResolvedKeybindingFromConfig)(decodedRule.value);
      if (resolvedRule._tag === "Failure") {
        const detail = "Invalid shortcut or condition syntax.";
        issues.push(invalidEntryIssue(index, detail));
        yield* Effect.logWarning("ignoring invalid keybinding entry", {
          path: input.keybindingsConfigPath,
          index,
        });
        continue;
      }
      keybindings.push(decodedRule.value);
    }

    return { keybindings, issues, source: rawConfig };
  });
}

export function makeWriteConfigAtomically(input: {
  readonly keybindingsConfigPath: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}) {
  return (rules: readonly KeybindingRule[], expectedRevision: string) =>
    Schema.encodeEffect(KeybindingsConfigPrettyJson)(rules).pipe(
      Effect.map((encoded) => `${encoded}\n`),
      Effect.tap(() =>
        input.fileSystem.makeDirectory(input.path.dirname(input.keybindingsConfigPath), {
          recursive: true,
        }),
      ),
      Effect.flatMap((content) =>
        writeSafeConfigEffect({
          configPath: input.keybindingsConfigPath,
          expectedRevision,
          content,
        }),
      ),
      Effect.mapError(
        (cause) =>
          new KeybindingsConfigError({
            configPath: input.keybindingsConfigPath,
            detail:
              cause instanceof KeybindingsConfigError
                ? cause.detail
                : "failed to encode keybindings config",
            cause,
          }),
      ),
    );
}
