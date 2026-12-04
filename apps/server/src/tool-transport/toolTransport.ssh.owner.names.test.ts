import { expect, it, vi } from "vitest";

import { runTypedSshToolCommand, type TypedSshToolOwner } from "./toolTransport.ssh.owner.ts";

it("never lists an escaped non-UTF-8 name to a provider tool (E4a)", async () => {
  const owner = {
    listSshOwnerWorkspaceDirectory: vi.fn(async () => ({
      entries: [
        { name: "My Notes ü — $(x).txt", directory: false },
        { name: "caf\\xE9.txt", directory: false, nameNotUtf8: true },
      ],
      truncated: false,
    })),
  } as unknown as TypedSshToolOwner;
  const result = await runTypedSshToolCommand({
    capability: { targetId: "ssh:box", workspaceRoot: "/srv", withOwner: (_id, use) => use(owner) },
    command: { kind: "directory.list", relativeDir: "" },
  });
  expect(result).toEqual({
    kind: "directory",
    entries: [{ name: "My Notes ü — $(x).txt", directory: false }],
    truncated: false,
  });
});
