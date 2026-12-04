const DROP_CAPTURE_TTL_MS = 30_000;

export interface NativeDropLike {
  readonly isTrusted: boolean;
  readonly dataTransfer: { readonly files: ArrayLike<unknown> } | null;
}

/** Private preload closure: only trusted DOM drop events can populate a consumable path list. */
export function createNativeDropCapture(
  getPath: (file: unknown) => string,
  now: () => number = Date.now,
): {
  capture: (event: NativeDropLike) => void;
  consume: () => readonly string[] | null;
} {
  let captured: { readonly paths: readonly string[]; readonly at: number } | null = null;
  return {
    capture(event) {
      if (!event.isTrusted) return;
      captured = null;
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0 || files.length > 256) return;
      const paths: string[] = [];
      for (let index = 0; index < files.length; index += 1) {
        try {
          const path = getPath(files[index]);
          if (!path || path.length > 32_768 || path.includes("\u0000")) return;
          paths.push(path);
        } catch {
          return;
        }
      }
      captured = { paths, at: now() };
    },
    consume() {
      const result = captured;
      captured = null;
      if (!result || now() - result.at > DROP_CAPTURE_TTL_MS) return null;
      return result.paths;
    },
  };
}
