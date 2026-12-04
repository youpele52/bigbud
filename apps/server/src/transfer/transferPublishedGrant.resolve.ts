import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import { TransferGrantError } from "./transferGrantAuthority.ts";

export async function resolvePublishedOutputLocation(input: {
  readonly snapshot: TransferSnapshot;
  readonly execution: TransferExecutionRow;
  readonly destinationPath: string;
}): Promise<{ readonly canonicalLocalPath: string; readonly destinationRoot: string }> {
  const { snapshot, execution, destinationPath } = input;
  if (
    !["done", "doneWithWarnings"].includes(snapshot.state) ||
    execution.direction !== "download" ||
    (execution.kind !== "agent" && execution.kind !== "directSsh") ||
    execution.transferId !== snapshot.transferId ||
    !execution.sourceTargetId ||
    execution.placement !== "tree" ||
    execution.destinationTargetId !== null ||
    !execution.destinationRoot ||
    !execution.destinationRelative ||
    !isAbsolute(execution.destinationRoot) ||
    isAbsolute(execution.destinationRelative) ||
    execution.destinationRelative.split(/[\\/]/).includes("..") ||
    !isAbsolute(destinationPath)
  ) {
    throw new TransferGrantError("Transfer has no eligible local published output.");
  }
  const destinationRoot = resolve(execution.destinationRoot, execution.destinationRelative);
  const rootRelative = relative(destinationRoot, destinationPath);
  if (
    rootRelative === "" ||
    rootRelative === ".." ||
    rootRelative.startsWith(`..${sep}`) ||
    isAbsolute(rootRelative) ||
    !snapshot.published.some((item) => item.destinationPath === destinationPath)
  ) {
    throw new TransferGrantError("Path is not a published output for this transfer.");
  }
  const rootInfo = await lstat(destinationRoot);
  const rootCanonical = await realpath(destinationRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || rootCanonical !== destinationRoot) {
    throw new TransferGrantError("Published output destination folder is not canonical.");
  }
  const fileInfo = await lstatWithoutSymlinkComponents(destinationRoot, rootRelative);
  const fileCanonical = await realpath(destinationPath);
  const canonicalRelative = relative(destinationRoot, fileCanonical);
  if (
    (!fileInfo.isFile() && !fileInfo.isDirectory()) ||
    fileInfo.isSymbolicLink() ||
    fileCanonical !== destinationPath ||
    canonicalRelative === "" ||
    canonicalRelative === ".." ||
    canonicalRelative.startsWith(`..${sep}`) ||
    isAbsolute(canonicalRelative)
  ) {
    throw new TransferGrantError(
      "Published output is not a canonical file or directory under its destination folder.",
    );
  }
  return { canonicalLocalPath: fileCanonical, destinationRoot };
}

async function lstatWithoutSymlinkComponents(root: string, relativePath: string) {
  const components = relativePath.split(sep);
  let current = root;
  let info: Awaited<ReturnType<typeof lstat>> | undefined;
  for (const [index, component] of components.entries()) {
    current = join(current, component);
    info = await lstat(current);
    if (info.isSymbolicLink() || (index < components.length - 1 && !info.isDirectory())) {
      throw new TransferGrantError("Published output path contains a symlink component.");
    }
  }
  if (!info) throw new TransferGrantError("Published output path is empty.");
  return info;
}
