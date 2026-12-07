import { isAbsolute, relative, resolve, sep } from "node:path";

import type { TransferPublished } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type {
  RemoteAgentTransferFrame,
  TransferEntry,
} from "../remote-agent/remoteAgentProtocol.transfer.ts";

import type { ResolvedTransferEndpoint, ResolvedTransferSpec } from "./transferResolvedSpec.ts";

const decode = (value: Uint8Array) => Buffer.from(value).toString("utf8");

export function mergeSourceEndpoints(
  sources: ResolvedTransferSpec["sources"],
): ResolvedTransferEndpoint {
  const first = sources[0];
  if (!first || sources.some((source) => source.kind !== first.kind)) {
    throw new Error("Transfer sources must share one resolved endpoint kind.");
  }
  if (first.kind === "local") {
    return {
      kind: "local",
      paths: sources.flatMap((source) => (source.kind === "local" ? source.paths : [])),
    };
  }
  if (
    sources.some(
      (source) =>
        source.kind !== "workspace" ||
        source.executionTargetId !== first.executionTargetId ||
        source.workspaceRoot !== first.workspaceRoot,
    )
  ) {
    throw new Error("Transfer sources must share one authorized workspace root.");
  }
  return {
    ...first,
    relativePaths: sources.flatMap((source) =>
      source.kind === "workspace" ? source.relativePaths : [],
    ),
  };
}

export function toPublished(
  response: Extract<RemoteAgentTransferFrame, { type: "transferControlResponse" }>,
  destinationRoot: string,
  sourcePaths: ReadonlyMap<number, string>,
  sourceKinds: ReadonlyMap<number, "file" | "directory"> = new Map(),
  sourceEntries: ReadonlyMap<number, TransferEntry> = new Map(),
): ReadonlyArray<TransferPublished> {
  return response.value.published.map((entry) => {
    const relativePath = decode(entry.relativePath);
    const kind = sourceKinds.get(entry.index);
    const sizeBytes = publishedFileSizeBytes(entry.index, sourceEntries);
    return {
      sourcePath: sourcePaths.get(entry.index) ?? relativePath,
      destinationPath: publishedAbsolutePath(destinationRoot, entry.relativePath),
      renamed: entry.renamed,
      ...(kind ? { kind } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    };
  });
}

export function preservePublishedMetadata(
  published: ReadonlyArray<TransferPublished>,
  previous: ReadonlyArray<TransferPublished>,
): ReadonlyArray<TransferPublished> {
  const previousByDestination = new Map(previous.map((entry) => [entry.destinationPath, entry]));
  return published.map((entry) => {
    const saved = previousByDestination.get(entry.destinationPath);
    return saved
      ? {
          ...entry,
          sourcePath: saved.sourcePath,
          ...(saved.kind ? { kind: saved.kind } : {}),
          ...(saved.sizeBytes !== undefined ? { sizeBytes: saved.sizeBytes } : {}),
        }
      : entry;
  });
}

function publishedFileSizeBytes(
  index: number,
  entries: ReadonlyMap<number, TransferEntry>,
): number | undefined {
  const entry = entries.get(index);
  return entry?.kind === 1 &&
    entry.skip === 0 &&
    Number.isSafeInteger(entry.size) &&
    entry.size >= 0
    ? entry.size
    : undefined;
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
