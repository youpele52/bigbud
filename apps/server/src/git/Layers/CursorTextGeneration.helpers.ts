/**
 * Cursor text generation helpers: operation names, defaults, error mapping and JSON
 * extraction from ACP output.
 *
 * @module CursorTextGeneration.helpers
 */
import { TextGenerationError, type CursorSettings } from "@bigbud/contracts";
import type * as EffectAcpErrors from "effect-acp/errors";

import { isAcpAuthenticateTimeoutError } from "../../provider/acp/AcpSessionRuntime.start.ts";
import { GROK_BUILD_SIGN_IN_DETAIL } from "../../provider/Layers/Cursor/Adapter.startSession.errors.ts";

export type CursorTextGenerationOperation =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateThreadElevatorSummary"
  | "generatePromptSuggestion"
  | "generateSpokenSummary"
  | "generateDictationCleanup";

export const CURSOR_TIMEOUT_MS = 180_000;
export const DEFAULT_CURSOR_SETTINGS: CursorSettings = {
  enabled: false,
  binaryPath: "",
  apiEndpoint: "",
  customModels: [],
};

export function mapCursorTextGenerationError(
  operation: CursorTextGenerationOperation,
  detail: string,
  cause: unknown,
): TextGenerationError {
  // A signed-out Grok Build never answers `authenticate`; say how to sign in, as sessions do.
  const signedOut =
    typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    isAcpAuthenticateTimeoutError(cause as EffectAcpErrors.AcpError);
  return new TextGenerationError({
    operation,
    detail: signedOut ? GROK_BUILD_SIGN_IN_DETAIL : detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

export function isTextGenerationError(error: unknown): error is TextGenerationError {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "TextGenerationError"
  );
}

export function extractJsonObjectString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }

  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;

  let depth = 0;
  let start = -1;
  let inString = false;
  let escaping = false;

  for (let index = 0; index < candidate.length; index += 1) {
    const char = candidate[index];
    if (escaping) {
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = inString;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) {
      continue;
    }
    if (char === "{") {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        return candidate.slice(start, index + 1);
      }
    }
  }

  return candidate;
}
