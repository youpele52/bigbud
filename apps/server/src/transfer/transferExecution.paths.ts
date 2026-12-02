import { isAbsolute, relative, resolve, sep } from "node:path";

import type { TransferPublished } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";

const decode = (value: Uint8Array) => Buffer.from(value).toString("utf8");

export function toPublished(
  response: Extract<RemoteAgentTransferFrame, { type: "transferControlResponse" }>,
  destinationRoot: string,
  sourcePaths: ReadonlyMap<number, string>,
): ReadonlyArray<TransferPublished> {
  return response.value.published.map((entry) => {
    const relativePath = decode(entry.relativePath);
    return {
      sourcePath: sourcePaths.get(entry.index) ?? relativePath,
      destinationPath: publishedAbsolutePath(destinationRoot, entry.relativePath),
      renamed: entry.renamed,
    };
  });
}

export function publishedAbsolutePath(root: string, relativePath: Uint8Array): string {
  const resolvedRoot = resolve(root);
  const path = resolve(resolvedRoot, decode(relativePath));
  const pathFromRoot = relative(resolvedRoot, path);
  if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
    throw new Error("Agent returned a published path outside the resolved destination root.");
  }
  return path;
}
