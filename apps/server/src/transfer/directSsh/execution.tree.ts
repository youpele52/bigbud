import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, link, unlink, rmdir } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { listDirectSshTree } from "./tree.ts";

import { DirectSshTransferError } from "./errors.ts";

export interface DirectSshTreeFile {
  readonly path: string;
  readonly relativePath: string;
  readonly bytes: number;
  readonly rootPath: string;
  readonly rootName: string;
  readonly rootDirectory: boolean;
}

export interface DirectSshLocalTree {
  readonly files: ReadonlyArray<DirectSshTreeFile>;
  readonly directories: ReadonlyArray<{ readonly rootPath: string; readonly relativePath: string }>;
  readonly roots: ReadonlyArray<{
    readonly path: string;
    readonly name: string;
    readonly directory: boolean;
  }>;
}

export function directSshSizeMetadata(
  sizes: ReadonlyMap<string, number | undefined>,
  rootPath: string,
): { readonly sizeBytes?: number } {
  const sizeBytes = sizes.get(rootPath);
  return sizeBytes === undefined ? {} : { sizeBytes };
}

/** Walks with lstat so symlink files/directories are never followed. */
export async function collectDirectSshLocalTree(
  paths: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<DirectSshLocalTree> {
  const files: DirectSshTreeFile[] = [];
  const directories: { rootPath: string; relativePath: string }[] = [];
  const roots: { path: string; name: string; directory: boolean }[] = [];
  for (const rawPath of paths) {
    signal?.throwIfAborted();
    const rootPath = resolve(rawPath);
    const rootInfo = await lstat(rootPath);
    if (rootInfo.isSymbolicLink() || (!rootInfo.isFile() && !rootInfo.isDirectory())) continue;
    const rootName = basename(rootPath);
    const rootDirectory = rootInfo.isDirectory();
    roots.push({ path: rootPath, name: rootName, directory: rootDirectory });
    if (rootDirectory) directories.push({ rootPath, relativePath: rootName });
    const visit = async (path: string) => {
      signal?.throwIfAborted();
      const info = await lstat(path);
      if (info.isSymbolicLink()) return;
      if (info.isDirectory()) {
        if (path !== rootPath) {
          const rel = relative(rootPath, path).split(sep).join("/");
          directories.push({ rootPath, relativePath: `${rootName}/${rel}` });
        }
        for (const child of await readdir(path)) await visit(join(path, child));
      } else if (info.isFile()) {
        const rel = rootDirectory
          ? `${rootName}/${relative(rootPath, path).split(sep).join("/")}`
          : rootName;
        files.push({
          path,
          relativePath: rel,
          bytes: info.size,
          rootPath,
          rootName,
          rootDirectory,
        });
      }
    };
    await visit(rootPath);
  }
  return { files, directories, roots };
}

export async function collectDirectSshWorkspaceTree(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  sourceRoots: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<DirectSshLocalTree> {
  const files: DirectSshTreeFile[] = [];
  const directories: { rootPath: string; relativePath: string }[] = [];
  const roots: { path: string; name: string; directory: boolean }[] = [];
  for (const rootPath of sourceRoots) {
    signal?.throwIfAborted();
    const info = await owner.workspaceEntryInfo({
      executionTargetId,
      workspaceRoot,
      relativePath: rootPath,
    });
    if (info.kind !== "file" && info.kind !== "directory")
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        "Remote source is not a regular file or directory.",
      );
    const rootName = posix.basename(rootPath) || "download";
    const rootDirectory = info.kind === "directory";
    roots.push({ path: rootPath, name: rootName, directory: rootDirectory });
    if (rootDirectory) directories.push({ rootPath, relativePath: rootName });
    if (info.kind === "file") {
      files.push({
        path: rootPath,
        relativePath: rootName,
        bytes: info.size,
        rootPath,
        rootName,
        rootDirectory: false,
      });
      continue;
    }
    for (const entry of await listDirectSshTree(
      owner,
      executionTargetId,
      workspaceRoot,
      rootPath,
      signal,
    )) {
      const relativePath = posix.join(rootName, posix.relative(rootPath, entry.relativePath));
      if (entry.directory) {
        directories.push({ rootPath, relativePath });
        continue;
      }
      const file = await owner.workspaceEntryInfo({
        executionTargetId,
        workspaceRoot,
        relativePath: entry.relativePath,
      });
      if (file.kind === "file")
        files.push({
          path: entry.relativePath,
          relativePath,
          bytes: file.size,
          rootPath,
          rootName,
          rootDirectory: true,
        });
    }
  }
  return { files, directories, roots };
}

/** Publishes a verified local stage without replacing or merging any existing destination. */
export async function publishLocalDirectoryNoReplace(
  stage: string,
  requestedPath: string,
  signal?: AbortSignal,
): Promise<string> {
  const parent = dirname(requestedPath);
  const name = basename(requestedPath);
  const extensionAt = name.lastIndexOf(".");
  const stem = extensionAt > 0 ? name.slice(0, extensionAt) : name;
  const extension = extensionAt > 0 ? name.slice(extensionAt) : "";
  for (let suffix = 1; suffix <= 100; suffix++) {
    const candidate = join(parent, suffix === 1 ? name : `${stem} (${suffix})${extension}`);
    try {
      await mkdir(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    const createdFiles: { path: string; dev: number; ino: number }[] = [];
    const createdDirectories = [candidate];
    try {
      signal?.throwIfAborted();
      await copyContents(stage, candidate, createdFiles, createdDirectories, signal);
      signal?.throwIfAborted();
      return candidate;
    } catch (error) {
      for (const entry of createdFiles.toReversed()) {
        const current = await lstat(entry.path).catch(() => undefined);
        if (current?.dev === entry.dev && current.ino === entry.ino)
          await unlink(entry.path).catch(() => undefined);
      }
      for (const directory of createdDirectories.toReversed())
        await rmdir(directory).catch(() => undefined);
      throw error;
    }
  }
  throw new DirectSshTransferError(
    "DIRECT_SSH_NEST_RACE",
    "No free local directory name after 100 attempts.",
  );
}

async function copyContents(
  source: string,
  destination: string,
  files: { path: string; dev: number; ino: number }[],
  dirs: string[],
  signal?: AbortSignal,
): Promise<void> {
  for (const name of await readdir(source)) {
    signal?.throwIfAborted();
    const from = join(source, name);
    const to = join(destination, name);
    const info = await lstat(from);
    if (info.isSymbolicLink())
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        "Unexpected symlink in local transfer stage.",
      );
    if (info.isDirectory()) {
      await mkdir(to);
      dirs.push(to);
      await copyContents(from, to, files, dirs, signal);
    } else if (info.isFile()) {
      await link(from, to);
      const linked = await lstat(to);
      files.push({ path: to, dev: linked.dev, ino: linked.ino });
    }
  }
}

export function newDirectSshStageName(): string {
  return `.bigbud-xfer-${randomBytes(16).toString("hex")}`;
}
