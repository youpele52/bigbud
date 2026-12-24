import { Effect, Option, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TextGenerationError, type ClaudeModelSelection } from "@bigbud/contracts";
import {
  normalizeClaudeModelOptionsWithCapabilities,
  resolveApiModelId,
} from "@bigbud/shared/model";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";
import type { ClaudeHarnessConfig } from "../../provider/Layers/Claude/Adapter.types.ts";
import { materializeClaudeQuerySettings } from "../../provider/Layers/Claude/Adapter.session.options.ts";
import { getClaudeModelCapabilities } from "../../provider/Layers/Claude/Provider.ts";
import { normalizeCliError, toJsonSchemaObject } from "../Utils.ts";
import type {
  TextGenerationShape,
  MetadataTextGenerationAttempt,
} from "../Services/TextGeneration.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

/** Checked against Claude Code 2.1.357 (A0.3): the only tool left is structured output. */
export const CLAUDE_TOOL_FREE_ARGS = [
  "--tools",
  "",
  "--strict-mcp-config",
  "--no-session-persistence",
  "--disable-slash-commands",
] as const;

const ClaudeOutputEnvelope = Schema.Struct({ structured_output: Schema.Unknown });

/** One structured Claude CLI implementation for direct Claude and its resolved CLIProxy harness. */
export function makeClaudeJsonRunner(
  commandSpawner: typeof ChildProcessSpawner.ChildProcessSpawner.Service,
  serverSettingsService: typeof ServerSettingsService.Service,
) {
  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
    protectedHarness: boolean,
  ) =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        protectedHarness
          ? new TextGenerationError({ operation, detail: "Failed to collect Claude CLI output." })
          : normalizeCliError("claude", operation, cause, "Failed to collect process output"),
      ),
    );

  return Effect.fn("runClaudeJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    modelSelection,
    harness,
    metadataAttempt,
    toolFree = false,
  }: {
    operation: keyof TextGenerationShape;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: ClaudeModelSelection;
    harness?: ClaudeHarnessConfig;
    metadataAttempt?: MetadataTextGenerationAttempt;
    /**
     * No built-in tools, no MCP servers, no user, project or local settings (so no user hooks),
     * no saved session and no slash commands; permissions are never bypassed.
     */
    toolFree?: boolean;
  }): Effect.fn.Return<S["Type"], TextGenerationError, S["DecodingServices"]> {
    const jsonSchemaStr = JSON.stringify(toJsonSchemaObject(outputSchemaJson));
    const normalizedOptions = normalizeClaudeModelOptionsWithCapabilities(
      harness?.modelCapabilities ?? getClaudeModelCapabilities(modelSelection.model),
      modelSelection.options,
    );
    const settings = {
      ...(harness?.protectedSettingsEnvironment
        ? { env: harness.protectedSettingsEnvironment, apiKeyHelper: "" }
        : {}),
      ...(typeof normalizedOptions?.thinking === "boolean"
        ? { alwaysThinkingEnabled: normalizedOptions.thinking }
        : {}),
      ...(normalizedOptions?.fastMode ? { fastMode: true } : {}),
    };
    const claudeSettings =
      metadataAttempt?.providerSettings.claudeAgent ??
      (yield* serverSettingsService.getSettings.pipe(
        Effect.map((value) => value.providers.claudeAgent),
        Effect.catch(() => Effect.undefined),
      ));
    const runClaudeCommand = Effect.fn("runClaudeJson.runClaudeCommand")(function* () {
      // Reuse the harness's restricted file materialization; credentials never enter argv.
      const lease = harness?.protectedSettingsEnvironment
        ? yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () => materializeClaudeQuerySettings({ settings }),
              catch: () =>
                new TextGenerationError({
                  operation,
                  detail: "Could not prepare protected Claude settings.",
                }),
            }),
            (value) => Effect.promise(value.cleanup),
          )
        : null;
      const settingsArgument =
        lease?.options.settings ??
        (Object.keys(settings).length ? JSON.stringify(settings) : undefined);
      const command = makeShellSafeCommand(
        harness?.binaryPath || claudeSettings?.binaryPath || "claude",
        [
          "-p",
          prompt,
          "--output-format",
          "json",
          "--json-schema",
          jsonSchemaStr,
          "--model",
          harness ? modelSelection.model : resolveApiModelId(modelSelection),
          ...(normalizedOptions?.effort ? ["--effort", normalizedOptions.effort] : []),
          ...(toolFree
            ? ["--setting-sources", ""]
            : harness?.settingSources
              ? ["--setting-sources", harness.settingSources.join(",")]
              : []),
          ...(typeof settingsArgument === "string" ? ["--settings", settingsArgument] : []),
          ...(toolFree ? CLAUDE_TOOL_FREE_ARGS : ["--dangerously-skip-permissions"]),
        ],
        {
          cwd,
          ...(harness?.environment ? { env: { ...process.env, ...harness.environment } } : {}),
          stdin: { stream: Stream.encodeText(Stream.make(prompt)) },
        },
      );
      if (metadataAttempt) yield* metadataAttempt.beforeDispatch();
      const child = yield* commandSpawner.spawn(command).pipe(
        Effect.mapError((cause) =>
          harness
            ? new TextGenerationError({
                operation,
                detail: "Failed to spawn the configured Claude CLI.",
              })
            : normalizeCliError("claude", operation, cause, "Failed to spawn Claude CLI process"),
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          readStreamAsString(operation, child.stdout, !!harness),
          readStreamAsString(operation, child.stderr, !!harness),
          child.exitCode.pipe(
            Effect.mapError((cause) =>
              harness
                ? new TextGenerationError({
                    operation,
                    detail: "Failed to read Claude CLI exit code.",
                  })
                : normalizeCliError(
                    "claude",
                    operation,
                    cause,
                    "Failed to read Claude CLI exit code",
                  ),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        const detail = stderr.trim() || stdout.trim();
        return yield* new TextGenerationError({
          operation,
          detail:
            !harness && detail
              ? `Claude CLI command failed: ${detail}`
              : `Claude CLI command failed with code ${exitCode}.`,
          ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
        });
      }
      return stdout;
    });
    const rawStdout = yield* runClaudeCommand().pipe(
      Effect.scoped,
      Effect.timeoutOption(180_000),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({
                operation,
                detail: "Claude CLI request timed out.",
                ...(metadataAttempt ? { metadataOutcome: "uncertain" as const } : {}),
              }),
            ),
          onSome: (value) => Effect.succeed(value),
        }),
      ),
    );
    const envelope = yield* Schema.decodeEffect(Schema.fromJsonString(ClaudeOutputEnvelope))(
      rawStdout,
    ).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        Effect.fail(
          new TextGenerationError({
            operation,
            detail: "Claude CLI returned unexpected output format.",
            ...(harness ? {} : { cause }),
            ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
          }),
        ),
      ),
    );
    return yield* Schema.decodeEffect(outputSchemaJson)(envelope.structured_output).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        Effect.fail(
          new TextGenerationError({
            operation,
            detail: "Claude returned invalid structured output.",
            ...(harness ? {} : { cause }),
            ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
          }),
        ),
      ),
    );
  });
}
