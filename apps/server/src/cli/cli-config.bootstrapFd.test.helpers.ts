import { closeSync, openSync } from "node:fs";

import { Effect } from "effect";

/** Read-only descriptor closed with the scope; Effect 4.2's `FileSystem.File` no longer exposes `fd`. */
export const openReadFdScoped = (filePath: string) =>
  Effect.acquireRelease(
    Effect.sync(() => openSync(filePath, "r")),
    (fd) => Effect.sync(() => closeSync(fd)),
  );
