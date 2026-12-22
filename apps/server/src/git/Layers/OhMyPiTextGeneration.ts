import { Effect, Schema } from "effect";
import { TextGenerationError } from "@bigbud/contracts";
import {
  runIsolatedOhMyPi,
  type OhMyPiBackgroundSettings,
} from "../../provider/Layers/OhMyPi/Background.ts";
import { toJsonSchemaObject } from "../Utils.ts";
import {
  makeStructuredTextGeneration,
  type StructuredRunner,
} from "./TextGeneration.structured.ts";

export function makeOhMyPiTextGeneration(settings: OhMyPiBackgroundSettings) {
  const run: StructuredRunner<"ohMyPi"> = (input) =>
    Effect.gen(function* () {
      const prompt = `${input.prompt}\n\nReturn only a JSON object matching this schema:\n${JSON.stringify(toJsonSchemaObject(input.outputSchema))}`;
      const text = yield* runIsolatedOhMyPi(
        settings,
        input.operation,
        input.modelSelection,
        prompt,
        input.metadataAttempt,
      );
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(input.outputSchema))(
        text,
      ).pipe(
        Effect.mapError(
          () =>
            new TextGenerationError({
              operation: input.operation,
              kind: "provider",
              detail: "oh-my-pi returned invalid structured output.",
            }),
        ),
      );
    });
  return makeStructuredTextGeneration("ohMyPi", run);
}
