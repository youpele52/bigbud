import type * as SchemaAST from "effect/SchemaAST";

/**
 * Parse options for decoding a caller's own input (agent tool arguments, provider service
 * payloads): issues echo the rejected value ("Expected …, got …") so the caller can correct it.
 * Effect 4.2 leaves inputs out of issues by default; keep that default for configuration,
 * credentials and other values that must not be echoed into messages.
 */
export const CALLER_INPUT_PARSE_OPTIONS = {
  reportInput: true,
} as const satisfies SchemaAST.ParseOptions;
