import { Effect } from "effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { TrimmedString } from "./baseSchemas";

const AntigravityBinaryPath = TrimmedString.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transformEffect({
      decode: (value) => Effect.succeed(value || "agy"),
      encode: (value) => Effect.succeed(value),
    }),
  ),
  Schema.withDecodingDefault(Effect.sync(() => "agy")),
);

/**
 * Antigravity (agy ACP) settings. Disabled by default; bigbud never stores
 * Google credentials, and sign-in stays in the native agy flow. No custom
 * models: the catalog comes from the ACP session's config options.
 */
export const AntigravitySettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  binaryPath: AntigravityBinaryPath,
});
export type AntigravitySettings = typeof AntigravitySettings.Type;
