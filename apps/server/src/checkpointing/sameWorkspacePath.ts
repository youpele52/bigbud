import { realpath } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";

const canonicalWorkspacePath = (cwd: string) =>
  Effect.tryPromise(() => realpath(cwd)).pipe(Effect.orElseSucceed(() => path.resolve(cwd)));

/**
 * Whether two local workspace spellings name the same directory. Local
 * provider sessions run in the canonical (realpath) folder, while thread
 * defaults keep the stored project root, which may be an alias such as `/var`
 * vs `/private/var` on macOS. Raw string comparison would misclassify the
 * default workspace as a different (workspace-scoped) checkpoint target.
 */
export const sameWorkspacePath = Effect.fn("sameWorkspacePath")(function* (
  left: string | null | undefined,
  right: string | null | undefined,
) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (yield* canonicalWorkspacePath(left)) === (yield* canonicalWorkspacePath(right));
});
