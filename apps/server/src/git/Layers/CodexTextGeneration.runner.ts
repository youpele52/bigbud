import { Effect, Option, Schema, Stream, type Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { FileSystem } from "effect/FileSystem";
import { TextGenerationError, type CodexModelSelection } from "@bigbud/contracts";

import type { MetadataTextGenerationAttempt } from "../Services/TextGeneration.ts";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";
import { closeJsonSchemaObjects, normalizeCliError, toJsonSchemaObject } from "../Utils.ts";
import { shouldEnableCodexCliFastMode } from "../../provider/Layers/Codex/Provider.cliOptions.ts";
import {
  readStreamAsString,
  safeUnlink,
  type CodexTextGenerationOperation,
  writeTempFile,
} from "./CodexTextGeneration.helpers.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

/**
 * Checked against Codex CLI 0.179.0; every flag and key exists since 0.150.0 and an unknown one
 * fails the run instead of silently keeping a capability. Skips `$CODEX_HOME/config.toml` (MCP
 * servers, plugins, profiles, notify, memories) while auth still comes from `CODEX_HOME`, and
 * removes the shell, local image reading, ChatGPT apps, plugins, hooks, memories, image
 * generation, web search and skill instructions. `-s read-only` still rejects `apply_patch`.
 */
export const CODEX_TOOL_FREE_ARGS = [
  "--ignore-user-config",
  "--disable",
  "shell_tool",
  "--disable",
  "view_image",
  "--disable",
  "apps",
  "--disable",
  "plugins",
  "--disable",
  "hooks",
  "--disable",
  "memories",
  "--disable",
  "multi_agent",
  "--disable",
  "image_generation",
  "--config",
  'web_search="disabled"',
  "--config",
  "skills.include_instructions=false",
  "--config",
  "skills.bundled.enabled=false",
] as const;

export function makeCodexJsonRunner(
  fileSystem: FileSystem,
  commandSpawner: typeof ChildProcessSpawner.ChildProcessSpawner.Service,
  serverSettingsService: typeof ServerSettingsService.Service,
) {
  return Effect.fn("runCodexJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    imagePaths = [],
    cleanupPaths = [],
    modelSelection,
    metadataAttempt,
    toolFree = false,
  }: {
    operation: CodexTextGenerationOperation;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    imagePaths?: ReadonlyArray<string>;
    cleanupPaths?: ReadonlyArray<string>;
    modelSelection: CodexModelSelection;
    metadataAttempt?: MetadataTextGenerationAttempt;
    /**
     * No shell, MCP servers, apps, plugins, hooks, web search or user config; the global
     * `$CODEX_HOME/AGENTS.md` cannot be turned off for one run and is still sent when present.
     */
    toolFree?: boolean;
  }): Effect.fn.Return<S["Type"], TextGenerationError, S["DecodingServices"] | Scope.Scope> {
    const schemaPath = yield* writeTempFile(
      fileSystem,
      operation,
      "codex-schema",
      JSON.stringify(closeJsonSchemaObjects(toJsonSchemaObject(outputSchemaJson))),
    );
    const outputPath = yield* writeTempFile(fileSystem, operation, "codex-output", "");
    const codexSettings =
      metadataAttempt?.providerSettings.codex ??
      (yield* Effect.map(
        serverSettingsService.getSettings,
        (settings) => settings.providers.codex,
      ).pipe(Effect.catch(() => Effect.undefined)));

    const runCodexCommand = Effect.fn("runCodexJson.runCodexCommand")(function* () {
      const fastMode = shouldEnableCodexCliFastMode({
        model: modelSelection.model,
        options: modelSelection.options,
        customModels: codexSettings?.customModels ?? [],
      });
      const reasoningEffort = modelSelection.options?.reasoningEffort ?? "low";
      const command = makeShellSafeCommand(
        codexSettings?.binaryPath || "codex",
        [
          "exec",
          "--ephemeral",
          "--skip-git-repo-check",
          "-s",
          "read-only",
          ...(toolFree ? CODEX_TOOL_FREE_ARGS : []),
          "--model",
          modelSelection.model,
          "--config",
          `model_reasoning_effort="${reasoningEffort}"`,
          ...(fastMode ? ["--config", `service_tier="fast"`] : []),
          "--output-schema",
          schemaPath,
          "--output-last-message",
          outputPath,
          ...imagePaths.flatMap((imagePath) => ["--image", imagePath]),
          "-",
        ],
        {
          env: {
            ...process.env,
            ...(codexSettings?.homePath ? { CODEX_HOME: codexSettings.homePath } : {}),
          },
          cwd,
          stdin: { stream: Stream.encodeText(Stream.make(prompt)) },
        },
      );
      // Durable intent is committed before a process can submit any paid work.
      if (metadataAttempt) yield* metadataAttempt.beforeDispatch();
      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCliError("codex", operation, cause, "Failed to spawn Codex CLI process"),
          ),
        );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          readStreamAsString(operation, child.stdout),
          readStreamAsString(operation, child.stderr),
          child.exitCode.pipe(
            Effect.mapError((cause) =>
              normalizeCliError("codex", operation, cause, "Failed to read Codex CLI exit code"),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        const detail = stderr.trim() || stdout.trim();
        return yield* new TextGenerationError({
          operation,
          detail: detail
            ? `Codex CLI command failed: ${detail}`
            : `Codex CLI command failed with code ${exitCode}.`,
          ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
        });
      }
    });
    const cleanup = Effect.all(
      [schemaPath, outputPath, ...cleanupPaths].map((filePath) => safeUnlink(fileSystem, filePath)),
      { concurrency: "unbounded" },
    ).pipe(Effect.asVoid);
    return yield* Effect.gen(function* () {
      yield* runCodexCommand().pipe(
        Effect.scoped,
        Effect.timeoutOption(180_000),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: "Codex CLI request timed out.",
                  ...(metadataAttempt ? { metadataOutcome: "uncertain" as const } : {}),
                }),
              ),
            onSome: () => Effect.void,
          }),
        ),
      );
      return yield* fileSystem.readFileString(outputPath).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to read Codex output file.",
              cause,
            }),
        ),
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson))),
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Codex returned invalid structured output.",
              cause,
              ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
            }),
          ),
        ),
      );
    }).pipe(Effect.ensuring(cleanup));
  }, Effect.scoped);
}
