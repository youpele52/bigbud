import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalWorkspaceWatchAgent } from "../../remote-agent/localWorkspaceWatchAgent.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

/**
 * Real-agent acceptance for E4a (names and host write checks): a freshly built
 * `bigbud-remote-agent` in ephemeral mode on a disposable temp workspace, driven through the real
 * server read and save path. Opt in with BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN=<absolute path>.
 */
const agentBinary = process.env.BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN;
const enabled = typeof agentBinary === "string" && isAbsolute(agentBinary);
const target = "ssh:host=fixture&transport=agent";
const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const privileged = process.getuid?.() === 0;

describe.skipIf(!enabled)("E4a names and write checks against a real remote agent", () => {
  let agent: LocalWorkspaceWatchAgent;
  let root: string;
  let runtime: ReturnType<typeof makeRemoteWorkspaceRuntime>;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-remote-names-")));
    agent = new LocalWorkspaceWatchAgent({ resolveBinary: () => agentBinary! });
    runtime = makeRemoteWorkspaceRuntime({ resolve: () => agent.getWorkspaceClient() });
  });

  afterAll(async () => {
    agent?.close();
    if (root) {
      await chmod(join(root, "locked"), 0o755).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  const read = (relativePath: string) =>
    Effect.runPromise(
      runtime.files.readFilePreview({ executionTargetId: target, cwd: root, relativePath }),
    );

  it("saves a file named with spaces, Unicode, a dash and shell syntax", async () => {
    const name = "My Notes ü — $(x).txt";
    await mkdir(join(root, "dir 'quoted'"));
    const relativePath = `dir 'quoted'/${name}`;
    await writeFile(join(root, relativePath), "before\n");
    const opened = await read(relativePath);
    // E4c: a patch-capable agent edits up to its 1 GiB cap.
    expect(opened.edit).toEqual({ mode: "guarded", maxBytes: 1024 * 1024 * 1024, patch: true });
    const saved = await Effect.runPromise(
      runtime.files.writeFile({
        executionTargetId: target,
        cwd: root,
        relativePath,
        contents: "after ü\n",
        expectedSha256: opened.sha256!,
        operationId: `names-${randomUUID()}`,
      }),
    );
    expect(saved.resultSha256).toBe(sha256("after ü\n"));
    expect(await readFile(join(root, relativePath), "utf8")).toBe("after ü\n");
    const listed = await readdir(join(root, "dir 'quoted'"));
    expect(listed.filter((entry) => !entry.startsWith(".bigbud-lock-"))).toEqual([name]);
  });

  it.skipIf(privileged)("reports a read-only file and folder from the host", async () => {
    await writeFile(join(root, "read only.txt"), "x");
    await chmod(join(root, "read only.txt"), 0o444);
    await mkdir(join(root, "locked"));
    await writeFile(join(root, "locked", "inside.txt"), "y");
    await chmod(join(root, "locked"), 0o555);
    const readOnly = await read("read only.txt");
    expect(readOnly.edit).toMatchObject({ reason: "fileNotWritable" });
    // The agent enforces it too: an atomic rename would otherwise replace the file.
    const refused = await Effect.runPromise(
      Effect.flip(
        runtime.files.writeFile({
          executionTargetId: target,
          cwd: root,
          relativePath: "read only.txt",
          contents: "replaced",
          expectedSha256: readOnly.sha256!,
          operationId: `names-${randomUUID()}`,
        }),
      ),
    );
    expect(refused).toMatchObject({
      writeDisposition: "terminal",
      detail: expect.stringContaining("permission"),
    });
    expect(await readFile(join(root, "read only.txt"), "utf8")).toBe("x");
    expect((await read("locked/inside.txt")).edit).toMatchObject({ reason: "folderNotWritable" });
  });

  it("keeps reserved names read only", async () => {
    await writeFile(join(root, ".bigbud-lock-manual"), "z");
    expect((await read(".bigbud-lock-manual")).edit).toMatchObject({
      mode: "readOnly",
      reason: "unsupportedTarget",
    });
  });
});
