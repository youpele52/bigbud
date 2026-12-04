import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { withV2RuntimeFixture } from "./Runtime.fixture.ts";
import { makeV2RemoteAgentFixture } from "./Remote.fixture.ts";
import { V2RemoteFiles } from "./Remote.files.ts";

it("never lists an escaped non-UTF-8 name to the provider (E4a)", async () => {
  await withV2RuntimeFixture(async ({ runtime, directory }) => {
    await writeFile(path.join(directory, "plain.txt"), "x");
    const agent = await makeV2RemoteAgentFixture(directory, runtime.options.config.profileRoot);
    const request = agent.client.connection.request.bind(agent.client.connection);
    vi.spyOn(agent.client.connection, "request").mockImplementation(async (...args) => {
      const frame = await request(...args);
      if (frame.type !== "listDirectoryResponse") return frame;
      const escaped = { path: "caf\\xE9.txt", isDirectory: false, isFile: true, sizeBytes: 1 };
      return {
        ...frame,
        value: {
          ...frame.value,
          entries: [...frame.value.entries, { ...escaped, nameNotUtf8: true }],
        },
      };
    });
    const remote = await V2RemoteFiles.open(
      "agent:names",
      directory,
      "names",
      async () => agent.client,
    );
    try {
      const listed = await remote.run({ action: "list", path: "." });
      expect(listed.entries).toContain("plain.txt");
      expect(listed.entries).not.toContain("caf\\xE9.txt");
    } finally {
      remote.close();
    }
  });
});
