import * as Effect from "effect/Effect";
import { expect, it } from "vitest";

import { listRemoteWorkspaceDirectoryFromSsh } from "./WorkspaceEntries.remote.ts";

it("leaves an escaped non-UTF-8 name out of the owner-backed listing (E4a)", async () => {
  const entries = await Effect.runPromise(
    listRemoteWorkspaceDirectoryFromSsh(
      {
        cwd: "/srv/project",
        executionTargetId: "ssh:host=box&transport=direct-ssh",
        relativeDir: "",
      },
      {
        listDirectory: async () => ({
          entries: [
            { name: "My Notes ü — $(x).txt", directory: false },
            { name: "caf\\xE9.txt", directory: false, nameNotUtf8: true },
          ],
          truncated: false,
        }),
      },
    ),
  );
  expect(entries).toEqual([{ path: "My Notes ü — $(x).txt", kind: "file" }]);
});
