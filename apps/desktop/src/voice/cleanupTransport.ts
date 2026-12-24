import { requestBackendCleanupChannel } from "../backend/backendCleanupChannel";

export interface CleanupCandidate {
  readonly id: number;
  readonly start: number;
  readonly end: number;
}

export interface CleanupInput {
  readonly fingerprint: string;
  readonly text: string;
  readonly candidates: ReadonlyArray<CleanupCandidate>;
}

interface Destination {
  readonly label: string;
  readonly fingerprint: string;
}

const MAX_INPUT_BYTES = 8 * 1024;
const MAX_CANDIDATES = 32;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

function isDestination(value: unknown): value is Destination {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<Destination>;
  return (
    typeof result.label === "string" &&
    result.label.length > 0 &&
    result.label.length <= 160 &&
    typeof result.fingerprint === "string" &&
    FINGERPRINT_PATTERN.test(result.fingerprint)
  );
}

export async function getCleanupDestination(): Promise<Destination | null> {
  try {
    const result = await requestBackendCleanupChannel("destination", {});
    return isDestination(result) ? result : null;
  } catch {
    return null;
  }
}

export async function requestCleanup(input: CleanupInput, signal: AbortSignal): Promise<number[]> {
  if (
    signal.aborted ||
    !FINGERPRINT_PATTERN.test(input.fingerprint) ||
    Buffer.byteLength(input.text, "utf8") > MAX_INPUT_BYTES ||
    input.candidates.length === 0 ||
    input.candidates.length > MAX_CANDIDATES ||
    !input.candidates.every(
      (candidate) =>
        Number.isSafeInteger(candidate.id) &&
        candidate.id >= 0 &&
        Number.isSafeInteger(candidate.start) &&
        Number.isSafeInteger(candidate.end) &&
        candidate.start >= 0 &&
        candidate.end > candidate.start &&
        candidate.end <= Buffer.byteLength(input.text, "utf8"),
    )
  )
    throw new Error("Invalid cleanup request");
  const result = await requestBackendCleanupChannel(
    "cleanup",
    {
      fingerprint: input.fingerprint,
      text: input.text,
      candidates: input.candidates,
    },
    signal,
  );
  if (
    !Array.isArray(result) ||
    result.length > input.candidates.length ||
    !result.every((id) => Number.isSafeInteger(id) && input.candidates.some((c) => c.id === id)) ||
    new Set(result).size !== result.length
  )
    throw new Error("Invalid cleanup response");
  return result as number[];
}
