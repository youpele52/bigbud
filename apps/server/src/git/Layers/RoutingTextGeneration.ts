/** Exact-model dispatch for every internal text-generation operation. */
import { Effect, Layer, Context, Option } from "effect";
import { TextGenerationError, type ModelSelection } from "@bigbud/contracts";

import {
  TextGeneration,
  type TextGenerationShape,
  type InternalTextGenerationContext,
  type MetadataTextGenerationAttempt,
  type MetadataTextGenerationContext,
} from "../Services/TextGeneration.ts";
import { makeOhMyPiTextGeneration } from "./OhMyPiTextGeneration.ts";
import { CodexTextGenerationLive } from "./CodexTextGeneration.ts";
import { ClaudeTextGenerationLive } from "./ClaudeTextGeneration.ts";
import { CursorTextGenerationLive } from "./CursorTextGeneration.ts";
import { OpencodeV2TextGenerationLive } from "./OpencodeV2TextGeneration.ts";
import {
  generateCopilotThreadElevatorSummaryNative,
  generateCopilotThreadTitleNative,
  generatePiThreadTitleNative,
} from "./ProviderNativeThreadTitleGeneration.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { ToolUpdateGate } from "../../command-admission/ToolUpdateGate.ts";
import { runInternalTextGeneration } from "./InternalTextGenerationPolicy.ts";
import { runMetadataGenerationAttempt } from "./MetadataTextGeneration.ts";
import { sanitizeElevatorSummary } from "../Utils.ts";
import { shouldRetryGeneratedThreadTitle } from "../../orchestration/Layers/ProviderCommandReactorHelpers.ts";

/** A durable claim may await settings changes; its captured candidate must remain the one dispatched. */
function capture(selection: ModelSelection | null | undefined): ModelSelection | null {
  if (!selection) return null;
  const snapshot = structuredClone(selection);
  if (snapshot.options) Object.freeze(snapshot.options);
  return Object.freeze(snapshot);
}

class CodexTextGen extends Context.Service<CodexTextGen, TextGenerationShape>()(
  "t3/git/Layers/RoutingTextGeneration/CodexTextGen",
) {}
class ClaudeTextGen extends Context.Service<ClaudeTextGen, TextGenerationShape>()(
  "t3/git/Layers/RoutingTextGeneration/ClaudeTextGen",
) {}
class CursorTextGen extends Context.Service<CursorTextGen, TextGenerationShape>()(
  "t3/git/Layers/RoutingTextGeneration/CursorTextGen",
) {}
class OpencodeV2TextGen extends Context.Service<OpencodeV2TextGen, TextGenerationShape>()(
  "bigbud/git/Layers/RoutingTextGeneration/OpencodeV2TextGen",
) {}

/** Build one shared routing policy; injectable native services keep policy tests provider-free. */
export function makeInternalTextGenerationRouter(deps: {
  readonly codex: TextGenerationShape;
  readonly claude: TextGenerationShape;
  readonly cursor: TextGenerationShape;
  readonly opencodeV2?: TextGenerationShape;
  readonly serverSettingsService: typeof ServerSettingsService.Service;
  readonly isToolUpdating?: ((provider: ModelSelection["provider"]) => boolean) | undefined;
}): TextGenerationShape {
  const { codex, claude, cursor, serverSettingsService } = deps;
  const nativeDeps = { serverSettingsService };

  const omp = makeOhMyPiTextGeneration(serverSettingsService);
  const route = (selection: ModelSelection) => {
    switch (selection.provider) {
      case "ohMyPi":
        return omp;
      case "codex":
        return codex;
      case "claudeAgent":
        return claude;
      case "cursor":
        return cursor;
      case "opencodeV2":
        return deps.opencodeV2 ?? null;
      default:
        return null;
    }
  };
  const unsupported = (operation: string, selection: ModelSelection) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: `Provider '${selection.provider}' does not support ${operation} with the selected model.`,
      }),
    );

  const run = <A extends object>(
    operation: keyof TextGenerationShape,
    input: InternalTextGenerationContext &
      MetadataTextGenerationContext & {
        readonly successfulModelSelection?: ModelSelection | null;
        readonly message?: string;
        readonly transcript?: string;
        readonly attachments?: ReadonlyArray<unknown> | undefined;
        readonly titleSeed?: string | undefined;
        readonly verifiedThreadModelOnly?: boolean;
      },
    dispatch: (
      selection: ModelSelection,
      metadataAttempt?: MetadataTextGenerationAttempt,
    ) => Effect.Effect<A, TextGenerationError>,
  ) =>
    Effect.gen(function* () {
      // Not dispatched and not counted as a failure: it may run again after the tool update.
      const generate: typeof dispatch = (selection, attempt) =>
        deps.isToolUpdating?.(selection.provider)
          ? Effect.fail(
              new TextGenerationError({
                operation,
                detail: `Provider '${selection.provider}' is unavailable while its tool is being updated.`,
                metadataOutcome: "unavailable",
              }),
            )
          : dispatch(selection, attempt);
      for (const field of ["message", "transcript"] as const) {
        if (
          field in input &&
          typeof input[field] === "string" &&
          input[field].trim().length === 0 &&
          !(
            field === "message" &&
            "attachments" in input &&
            Array.isArray(input.attachments) &&
            input.attachments.length > 0
          )
        ) {
          return yield* new TextGenerationError({
            operation,
            detail: `Invalid input: ${field} is empty.`,
            kind: "invalid-input",
          });
        }
      }
      if (
        input.metadataAttempt &&
        (operation === "generateThreadTitle" || operation === "generateThreadElevatorSummary")
      ) {
        return yield* runMetadataGenerationAttempt({
          operation,
          attempt: input.metadataAttempt,
          ...(input.titleSeed !== undefined ? { titleSeed: input.titleSeed } : {}),
          generate: (attempt) => generate(attempt.selection, attempt),
        });
      }
      const settings = yield* serverSettingsService.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: `Failed to load provider settings: ${cause.message}`,
              cause,
            }),
        ),
      );
      const preference = input.verifiedThreadModelOnly
        ? null
        : capture(settings.textGenerationModelSelection);
      const successful = capture(input.successfulModelSelection);
      const enabled = new Set(
        Object.entries(settings.providers)
          .filter(([, value]) => value.enabled)
          .map(([provider]) => provider),
      );
      return yield* runInternalTextGeneration({
        operation,
        preference,
        successful,
        generate: (selection) =>
          !enabled.has(selection.provider)
            ? Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: `Provider '${selection.provider}' is disabled.`,
                }),
              )
            : (selection.provider === "opencodeV2" && input.beforeV2Dispatch
                ? input
                    .beforeV2Dispatch(selection)
                    .pipe(Effect.andThen(Effect.suspend(() => generate(selection))))
                : generate(selection)
              ).pipe(
                Effect.flatMap((result) => {
                  const text =
                    operation === "generateThreadElevatorSummary" &&
                    "summary" in result &&
                    typeof result.summary === "string"
                      ? sanitizeElevatorSummary(result.summary)
                      : operation === "generateThreadTitle" &&
                          "title" in result &&
                          typeof result.title === "string"
                        ? result.title.trim()
                        : null;
                  const weakTitle =
                    operation === "generateThreadTitle" &&
                    text !== null &&
                    shouldRetryGeneratedThreadTitle({
                      generatedTitle: text,
                      ...(input.titleSeed !== undefined ? { titleSeed: input.titleSeed } : {}),
                    });
                  return text === "" || weakTitle
                    ? Effect.fail(
                        new TextGenerationError({
                          operation,
                          detail: "Provider returned unusable output.",
                          kind: "provider",
                        }),
                      )
                    : Effect.succeed({ ...result, actualModelSelection: selection });
                }),
              ),
      });
    });

  return {
    generateCommitMessage: (input) =>
      run("generateCommitMessage", input, (selection) => {
        const service = route(selection);
        return service
          ? service.generateCommitMessage({ ...input, modelSelection: selection })
          : unsupported("generateCommitMessage", selection);
      }),
    generatePrContent: (input) =>
      run("generatePrContent", input, (selection) => {
        const service = route(selection);
        return service
          ? service.generatePrContent({ ...input, modelSelection: selection })
          : unsupported("generatePrContent", selection);
      }),
    generateBranchName: (input) =>
      run("generateBranchName", input, (selection) => {
        const service = route(selection);
        return service
          ? service.generateBranchName({ ...input, modelSelection: selection })
          : unsupported("generateBranchName", selection);
      }),
    generateThreadTitle: (input) =>
      run("generateThreadTitle", input, (selection, metadataAttempt) => {
        const resolved = {
          ...input,
          ...(metadataAttempt ? { metadataAttempt } : {}),
          modelSelection: selection,
        };
        const service = route(selection);
        if (service) return service.generateThreadTitle(resolved);
        switch (selection.provider) {
          case "cliProxy":
            return claude.generateThreadTitle(resolved);
          case "pi":
            return generatePiThreadTitleNative(nativeDeps, {
              ...resolved,
              modelSelection: selection,
            });
          case "copilot":
            return generateCopilotThreadTitleNative(nativeDeps, {
              ...resolved,
              modelSelection: selection,
            });
          default:
            return unsupported("generateThreadTitle", selection);
        }
      }),
    generateThreadElevatorSummary: (input) =>
      run("generateThreadElevatorSummary", input, (selection, metadataAttempt) => {
        const resolved = {
          ...input,
          ...(metadataAttempt ? { metadataAttempt } : {}),
          modelSelection: selection,
        };
        if (selection.provider === "cliProxy")
          return claude.generateThreadElevatorSummary(resolved);
        if (selection.provider === "copilot")
          return generateCopilotThreadElevatorSummaryNative(nativeDeps, {
            ...resolved,
            modelSelection: selection,
          });
        const service = route(selection);
        return service
          ? service.generateThreadElevatorSummary(resolved)
          : unsupported("generateThreadElevatorSummary", selection);
      }),
    generatePromptSuggestion: (input) =>
      run("generatePromptSuggestion", input, (selection) => {
        const service = route(selection);
        return service
          ? service.generatePromptSuggestion({ ...input, modelSelection: selection })
          : unsupported("generatePromptSuggestion", selection);
      }),
    // Exact model, never a fallback; providers without the operation are unsupported.
    generateTerminalCommandSuggestion: (input) =>
      // A suggestion never falls back to a thread's last successful model.
      run(
        "generateTerminalCommandSuggestion",
        { ...input, successfulModelSelection: null },
        (selection) => {
          const generate = route(selection)?.generateTerminalCommandSuggestion;
          return generate
            ? generate({ ...input, modelSelection: selection })
            : unsupported("generateTerminalCommandSuggestion", selection);
        },
      ),
  } satisfies TextGenerationShape;
}

const makeRoutingTextGeneration = Effect.gen(function* () {
  return makeInternalTextGenerationRouter({
    codex: yield* CodexTextGen,
    claude: yield* ClaudeTextGen,
    cursor: yield* CursorTextGen,
    opencodeV2: yield* OpencodeV2TextGen,
    serverSettingsService: yield* ServerSettingsService,
    isToolUpdating: Option.getOrUndefined(yield* Effect.serviceOption(ToolUpdateGate))?.isHeld,
  });
});

const InternalCodexLayer = Layer.effect(CodexTextGen, TextGeneration).pipe(
  Layer.provide(CodexTextGenerationLive),
);
const InternalClaudeLayer = Layer.effect(ClaudeTextGen, TextGeneration).pipe(
  Layer.provide(ClaudeTextGenerationLive),
);
const InternalCursorLayer = Layer.effect(CursorTextGen, TextGeneration).pipe(
  Layer.provide(CursorTextGenerationLive),
);
const InternalOpencodeV2Layer = Layer.effect(OpencodeV2TextGen, TextGeneration).pipe(
  Layer.provide(OpencodeV2TextGenerationLive),
);

export const RoutingTextGenerationLive = Layer.effect(
  TextGeneration,
  makeRoutingTextGeneration,
).pipe(
  Layer.provide(InternalCodexLayer),
  Layer.provide(InternalClaudeLayer),
  Layer.provide(InternalCursorLayer),
  Layer.provide(InternalOpencodeV2Layer),
);
