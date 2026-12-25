import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ModelSelection } from "@bigbud/contracts";
import { Effect, Layer, Schema } from "effect";

import { ServerConfig } from "../../startup/config.ts";
import {
  RecentSuccessfulModel,
  type RecentSuccessfulModelShape,
} from "../Services/RecentSuccessfulModel.ts";

const MAX_FILE_BYTES = 16 * 1024;
const RecentModelFile = Schema.Struct({ version: Schema.Literal(1), selection: ModelSelection });
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(RecentModelFile));
const encodeFile = Schema.encodeSync(Schema.fromJsonString(RecentModelFile));

/**
 * Only providers that can run every internal operation (titles, Git text, suggestions,
 * terminal suggestions, voice) are worth remembering; others would break most fallbacks.
 */
const RECENT_MODEL_PROVIDERS = new Set<string>(["codex", "claudeAgent", "ohMyPi"]);
const isRecentCandidate = (selection: unknown): selection is ModelSelection =>
  Schema.is(ModelSelection)(selection) && RECENT_MODEL_PROVIDERS.has(selection.provider);

export function recentSuccessfulModelPath(stateDir: string): string {
  return join(stateDir, "text-generation", "recent-model.json");
}

export async function readRecentModel(file: string): Promise<ModelSelection | null> {
  try {
    const text = await readFile(file, "utf8");
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) return null;
    const decoded = decodeFile(text);
    return decoded._tag === "Some" && isRecentCandidate(decoded.value.selection)
      ? decoded.value.selection
      : null;
  } catch {
    return null;
  }
}

/** Keeps the latest success in memory; writes are coalesced so only the newest is persisted. */
export function makeRecentSuccessfulModel(input: {
  readonly file: string;
  readonly initial: ModelSelection | null;
}): RecentSuccessfulModelShape {
  let current = input.initial;
  let writes = Promise.resolve();
  let pending = false;
  // Chained, so a write requested during another is never lost; stale ones are no-ops.
  const flush = async () => {
    if (!pending) return;
    pending = false;
    const selection = current;
    if (!selection) return;
    const temporary = `${input.file}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(input.file), { recursive: true });
      await writeFile(temporary, `${encodeFile({ version: 1, selection })}\n`, "utf8");
      await rename(temporary, input.file);
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  };
  return {
    get: Effect.sync(() => current),
    record: (selection) =>
      Effect.sync(() => {
        if (!isRecentCandidate(selection)) return;
        if (current && JSON.stringify(current) === JSON.stringify(selection)) return;
        current = selection;
        pending = true;
        writes = writes.then(flush, flush);
      }),
  };
}

export const RecentSuccessfulModelLive = Layer.effect(
  RecentSuccessfulModel,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const file = recentSuccessfulModelPath(stateDir);
    const initial = yield* Effect.promise(() => readRecentModel(file));
    return makeRecentSuccessfulModel({ file, initial });
  }),
);
