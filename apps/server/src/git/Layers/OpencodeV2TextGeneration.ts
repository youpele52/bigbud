import { realpath } from "node:fs/promises";
import { Effect, Layer, Schema } from "effect";
import { TextGenerationError } from "@bigbud/contracts/workspace/git.errors.ts";
import { resolveOpencodeV2ConnectionMode } from "@bigbud/shared/serverSettings";
import { hasOpencodeV2NativeTrust } from "@bigbud/shared/opencodeNativeTrust";
import { TextGeneration, type TextGenerationShape } from "../Services/TextGeneration.ts";
import { toJsonSchemaObject } from "../Utils.ts";
import {
  makeStructuredTextGeneration,
  type StructuredRequest,
  type StructuredRunner,
} from "./TextGeneration.structured.ts";
import { makeGenerateDictationCleanup, makeGenerateSpokenSummary } from "./TextGeneration.voice.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { ThreadToolsActivation } from "../../provider/Services/OpencodeV2/ThreadToolsActivation.ts";
import { connectV2TextGeneration } from "../../provider/Layers/OpencodeV2/TextGeneration.connection.ts";
import { makeV2AuxiliaryTextGenerator } from "../../provider/Layers/OpencodeV2/TextGeneration.native.ts";
import {
  runAuthorizedV2,
  currentV2RequestContext,
  runV2RequestContext,
} from "../../provider/Layers/OpencodeV2/Client.guard.ts";
import { v2SharedRegistrationFile } from "../../provider/Layers/OpencodeV2/SharedService.registration.ts";
import { V2TextGenerationUncertain } from "../../provider/Layers/OpencodeV2/TextGeneration.errors.ts";

export type V2StructuredGenerationRequest<S extends Schema.Top> = StructuredRequest<
  "opencodeV2",
  S
>;
type Runner = StructuredRunner<"opencodeV2">;
/** Native text is not guaranteed JSON. Decode locally without retaining sensitive SDK causes. */
export function makeV2StructuredTextRunner(
  generate: (
    input: V2StructuredGenerationRequest<Schema.Top>,
    signal: AbortSignal,
  ) => Promise<string>,
): Runner {
  return (input) =>
    Effect.gen(function* () {
      const text = yield* Effect.tryPromise({
        try: (signal) =>
          generate(
            {
              ...input,
              prompt: `${input.prompt}\n\nReturn only a JSON object matching this schema:\n${JSON.stringify(toJsonSchemaObject(input.outputSchema))}`,
            },
            signal,
          ),
        catch: (error) =>
          Schema.is(TextGenerationError)(error)
            ? error
            : new TextGenerationError({
                operation: input.operation,
                ...(Schema.is(V2TextGenerationUncertain)(error)
                  ? { uncertaintyId: error.nativeSessionId }
                  : {}),
                kind: Schema.is(V2TextGenerationUncertain)(error)
                  ? "uncertain"
                  : error instanceof DOMException && error.name === "AbortError"
                    ? "cancelled"
                    : "provider",
                detail: Schema.is(V2TextGenerationUncertain)(error)
                  ? "OpenCode v2 generation dispatch is unconfirmed. No automatic retry; verify original work before starting another request."
                  : error instanceof DOMException && error.name === "AbortError"
                    ? "OpenCode v2 auxiliary generation cancelled."
                    : "OpenCode v2 auxiliary generation failed or timed out; uncertain native history was retained.",
              }),
      });
      return yield* Schema.decodeEffect(Schema.fromJsonString(input.outputSchema))(text).pipe(
        Effect.mapError(
          () =>
            new TextGenerationError({
              operation: input.operation,
              detail: "OpenCode v2 returned invalid structured output.",
            }),
        ),
      );
    });
}

/** Voice results are worthless once the caller gives up, so their sessions are disposable. */
const DISPOSABLE_OPERATIONS = new Set<string>([
  "generateSpokenSummary",
  "generateDictationCleanup",
]);

export function makeOpencodeV2TextGeneration(run: Runner): TextGenerationShape {
  return {
    ...makeStructuredTextGeneration("opencodeV2", run),
    // Sessions deny every tool (`V2_TEXT_GENERATION_PERMISSIONS`) and run in the empty folder.
    generateSpokenSummary: makeGenerateSpokenSummary("opencodeV2", run),
    generateDictationCleanup: makeGenerateDictationCleanup("opencodeV2", run),
  };
}

const makeLive = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const { consent } = yield* ThreadToolsActivation;
  const native = makeV2AuxiliaryTextGenerator({
    connect: (signal) => {
      const transport = currentV2RequestContext()?.transport;
      if (!transport) throw new Error("V2 auxiliary native authority unavailable.");
      return connectV2TextGeneration(transport, signal);
    },
  });
  const run = makeV2StructuredTextRunner(async (input, signal) => {
    const config = settings.currentSnapshot?.()?.settings.providers.opencodeV2;
    if (
      !config?.enabled ||
      resolveOpencodeV2ConnectionMode(config) !== "shared" ||
      !hasOpencodeV2NativeTrust(config)
    )
      throw new DOMException(
        "V2 native execution is disabled or its connection mode changed.",
        "AbortError",
      );
    return runAuthorizedV2(
      consent,
      config.serviceFile?.trim() || v2SharedRegistrationFile(),
      async () => {
        const context = currentV2RequestContext()!;
        try {
          const transport = await realpath(context.transport);
          context.permit.assertCurrent();
          const directory = await realpath(input.cwd);
          context.permit.assertCurrent();
          return await runV2RequestContext({ ...context, transport, operationSignal: signal }, () =>
            native({
              directory,
              operation: input.operation,
              selection: input.modelSelection,
              signal,
              prompt: input.prompt,
              disposable: DISPOSABLE_OPERATIONS.has(input.operation),
              ...(input.metadataAttempt
                ? {
                    beforeDispatch: async () => {
                      const result = await Effect.runPromise(
                        Effect.result(input.metadataAttempt!.beforeDispatch()),
                        { signal },
                      );
                      if (result._tag === "Failure") throw result.failure;
                    },
                  }
                : {}),
            }),
          );
        } catch (error) {
          if (Schema.is(V2TextGenerationUncertain)(error)) throw error;
          if (signal.aborted || context.permit.signal.aborted)
            throw new DOMException("V2 auxiliary authority revoked.", "AbortError");
          throw error;
        }
      },
    );
  });
  return makeOpencodeV2TextGeneration(run);
});

export const OpencodeV2TextGenerationLive = Layer.effect(TextGeneration, makeLive);
