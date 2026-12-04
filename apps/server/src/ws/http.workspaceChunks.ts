import { Effect, Stream } from "effect";

const CHUNK_BYTES = 256 * 1024;

export function workspaceFileChunks<E>(input: {
  readonly readRange: (offset: number, maxBytes: number) => Effect.Effect<{ bytes: Uint8Array }, E>;
  readonly start: number;
  readonly length: number;
}) {
  const end = input.start + input.length;
  return Stream.unfold(input.start, (offset) =>
    Effect.gen(function* () {
      if (offset >= end) return undefined;
      const limit = Math.min(CHUNK_BYTES, end - offset);
      const { bytes } = yield* input.readRange(offset, limit);
      if (!bytes.length || bytes.length > limit) {
        return yield* Effect.fail(new Error("Workspace file returned an invalid chunk length."));
      }
      return [bytes, offset + bytes.length] as const;
    }),
  );
}
