import { createWriteStream } from "node:fs";
import { mkdir, unlink, link } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { once } from "node:events";

import type { TransferPublished } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { assertDirectSshFileSize } from "./errors.ts";
import type { DirectSshTreeFile } from "./execution.tree.ts";
import { publishLocalNoReplace, stageName } from "./execution.staging.ts";
import { openDirectSshDownload } from "./download.ts";

export async function downloadDirectSshFileToLocal(
  owner: SshOwnerClientWorkspaceClient,
  source: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
  },
  destinationRoot: string,
  file: DirectSshTreeFile,
  stageRoot: string | undefined,
  signal?: AbortSignal,
): Promise<TransferPublished | undefined> {
  const download = await openDirectSshDownload(
    owner,
    {
      executionTargetId: source.executionTargetId,
      workspaceRoot: source.workspaceRoot,
      relativePath: file.path,
    },
    signal,
  );
  assertDirectSshFileSize(file.path, download.sizeBytes);
  await mkdir(destinationRoot, { recursive: true });
  const suffix = file.rootDirectory
    ? posix.relative(file.rootName, file.relativePath)
    : file.relativePath;
  const output = stageRoot ? join(stageRoot, suffix) : join(destinationRoot, file.relativePath);
  await mkdir(dirname(output), { recursive: true });
  const temp = join(dirname(output), stageName());
  const stream = createWriteStream(temp, { flags: "wx" });
  try {
    for await (const chunk of download.chunks) {
      signal?.throwIfAborted();
      if (!stream.write(chunk)) await once(stream, "drain");
    }
    stream.end();
    await once(stream, "close");
    if (stageRoot) {
      await link(temp, output);
      await unlink(temp);
      return undefined;
    }
    const actualOutput = await publishLocalNoReplace(temp, output);
    await unlink(temp);
    return {
      sourcePath: `${source.workspaceRoot}/${file.path}`,
      destinationPath: actualOutput,
      renamed: actualOutput !== output,
      kind: "file",
    };
  } catch (error) {
    stream.destroy();
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
