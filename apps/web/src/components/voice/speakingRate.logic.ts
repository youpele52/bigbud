import type { ReadbackState } from "@bigbud/contracts/voice";

/** Some models read at their own speed, so a rate control would do nothing. */
export function hasFixedRate(readback: Pick<ReadbackState, "voice" | "packs"> | null | undefined) {
  return Boolean(
    readback?.packs?.some(
      (pack) => pack.fixedRate && readback.voice?.startsWith(`neural:${pack.id}:`),
    ),
  );
}
