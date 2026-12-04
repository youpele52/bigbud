import { createHash } from "node:crypto";
import { posix } from "node:path";

import { vi } from "vitest";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { registerSshOwnerProductionOwner } from "../../ssh/sshOwnerProductionRegistry.ts";
import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import { makeResolvedTransferSpec } from "../transferResolvedSpec.ts";

interface MemoryUpload {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  data: Uint8Array;
  state: 1 | 3 | 4;
}

const makeFileVersion = (data: Uint8Array) => ({
  sizeBytes: data.byteLength,
  modifiedUnixSeconds: 1,
  changedUnixSeconds: 1,
  inode: 1,
});

export function memoryOwner() {
  const directories = new Set<string>();
  const files = new Map<string, Uint8Array>();
  const uploads = new Map<string, MemoryUpload>();
  const createDirectoryPaths: string[] = [];
  const begins: { uploadId: string; digest: string; path: string; received: number }[] = [];
  let generatedUploadIdByte = 0;
  const childNames = (relativeDir: string) => {
    const prefix = relativeDir ? `${relativeDir}/` : "";
    const paths = [...directories, ...files.keys()];
    const names = new Set(
      paths
        .filter((path) => path.startsWith(prefix) && path.length > prefix.length)
        .map((path) => path.slice(prefix.length).split("/")[0]!),
    );
    return [...names].map((name) => ({
      name,
      directory: directories.has(posix.join(relativeDir, name)),
    }));
  };
  const owner = {
    workspaceEntryInfo: vi.fn(async ({ relativePath }: { relativePath: string }) => {
      if (directories.has(relativePath))
        return { kind: "directory" as const, size: 0, mtimeMs: 1, birthtimeMs: 1 };
      const data = files.get(relativePath);
      return data
        ? { kind: "file" as const, size: data.byteLength, mtimeMs: 1, birthtimeMs: 1 }
        : { kind: "missing" as const, size: 0, mtimeMs: 0, birthtimeMs: 0 };
    }),
    listSshOwnerWorkspaceDirectory: vi.fn(async ({ relativeDir }: { relativeDir: string }) => ({
      entries: childNames(relativeDir),
      truncated: false,
    })),
    createSshOwnerWorkspaceDirectory: vi.fn(async ({ relativePath }: { relativePath: string }) => {
      createDirectoryPaths.push(relativePath);
      if (directories.has(relativePath) || files.has(relativePath)) return "alreadyExists" as const;
      directories.add(relativePath);
      return "created" as const;
    }),
    createSshOwnerWorkspaceFile: vi.fn(
      async ({ relativePath, contents }: { relativePath: string; contents: Uint8Array }) => {
        if (directories.has(relativePath) || files.has(relativePath))
          return "alreadyExists" as const;
        files.set(relativePath, Uint8Array.from(contents));
        return "created" as const;
      },
    ),
    deleteSshOwnerWorkspaceEntry: vi.fn(
      async ({
        relativePath,
        expectedDirectory,
      }: {
        relativePath: string;
        expectedDirectory: boolean;
      }) => {
        if (expectedDirectory) {
          if (!directories.has(relativePath)) return "notFound" as const;
          directories.delete(relativePath);
          for (const path of directories)
            if (path.startsWith(`${relativePath}/`)) directories.delete(path);
          for (const path of files.keys())
            if (path.startsWith(`${relativePath}/`)) files.delete(path);
          return "deleted" as const;
        }
        return files.delete(relativePath) ? ("deleted" as const) : ("notFound" as const);
      },
    ),
    renameWorkspaceEntry: vi.fn(
      async ({
        relativePath,
        destinationPath,
      }: {
        relativePath: string;
        destinationPath: string;
      }) => {
        if (directories.has(destinationPath) || files.has(destinationPath))
          return "alreadyExists" as const;
        if (files.has(relativePath)) {
          files.set(destinationPath, files.get(relativePath)!);
          files.delete(relativePath);
          return "done" as const;
        }
        if (directories.has(relativePath)) {
          directories.delete(relativePath);
          directories.add(destinationPath);
          for (const path of directories) {
            if (!path.startsWith(`${relativePath}/`)) continue;
            directories.delete(path);
            directories.add(`${destinationPath}${path.slice(relativePath.length)}`);
          }
          for (const [path, data] of files) {
            if (!path.startsWith(`${relativePath}/`)) continue;
            files.delete(path);
            files.set(`${destinationPath}${path.slice(relativePath.length)}`, data);
          }
          return "done" as const;
        }
        return "notFound" as const;
      },
    ),
    readSshOwnerWorkspaceFile: vi.fn(
      async (input: {
        readonly relativePath: string;
        readonly kind: string;
        readonly offset?: number;
        readonly length?: number;
      }) => {
        const data = files.get(input.relativePath) ?? new Uint8Array();
        const fileVersion = makeFileVersion(data);
        if (input.kind === "stat")
          return {
            data: new Uint8Array(),
            sizeBytes: data.byteLength,
            truncated: false,
            version: fileVersion,
          };
        if (input.kind === "digest") {
          const bytes = data.subarray(input.offset ?? 0, (input.offset ?? 0) + (input.length ?? 0));
          return {
            data: new Uint8Array(),
            sizeBytes: data.byteLength,
            truncated: false,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            version: fileVersion,
          };
        }
        if (input.kind === "chunk") {
          const offset = input.offset ?? 0;
          return {
            data: data.subarray(offset, offset + 1024 * 1024),
            sizeBytes: data.byteLength,
            truncated: false,
            version: fileVersion,
          };
        }
        return { data, sizeBytes: data.byteLength, truncated: false, version: fileVersion };
      },
    ),
    workspacePatch: vi.fn(
      async (input: {
        readonly relativePath: string;
        readonly step: string;
        readonly uploadId?: Uint8Array;
        readonly offset?: number;
        readonly data?: Uint8Array;
        readonly binding?: {
          readonly resultSize: number;
          readonly resultSha256: Uint8Array;
        };
      }) => {
        const uploadId =
          input.uploadId ??
          (input.step === "begin"
            ? Uint8Array.from({ length: 16 }, () => ++generatedUploadIdByte)
            : new Uint8Array());
        const id = Buffer.from(uploadId).toString("hex");
        let upload = uploads.get(id);
        if (input.step === "begin") {
          if (!upload) {
            upload = {
              path: input.relativePath,
              size: input.binding!.resultSize,
              sha256: Buffer.from(input.binding!.resultSha256).toString("hex"),
              data: new Uint8Array(),
              state: 1,
            };
            uploads.set(id, upload);
          }
          begins.push({
            uploadId: id,
            digest: upload.sha256,
            path: input.relativePath,
            received: upload.data.byteLength,
          });
          return {
            uploadId: Uint8Array.from(Buffer.from(id, "hex")),
            state: upload.state,
            received: upload.data.byteLength,
            composed: upload.state >= 3 ? upload.size : 0,
            refusal: "none" as const,
            ...(upload.state === 4 ? { resultSha256: upload.sha256 } : {}),
          };
        }
        if (!upload)
          return {
            uploadId: new Uint8Array(),
            state: 0,
            received: 0,
            composed: 0,
            refusal: "uploadUnknown" as const,
          };
        if (input.step === "part") {
          const offset = input.offset ?? 0;
          upload.data = Buffer.concat([
            Buffer.from(upload.data.subarray(0, offset)),
            Buffer.from(input.data ?? new Uint8Array()),
          ]);
          return {
            uploadId: Uint8Array.from(Buffer.from(id, "hex")),
            state: 1,
            received: upload.data.byteLength,
            composed: 0,
            refusal: "none" as const,
          };
        }
        if (input.step === "compose") {
          upload.state = 3;
          return {
            uploadId: Uint8Array.from(Buffer.from(id, "hex")),
            state: 3,
            received: upload.data.byteLength,
            composed: upload.data.byteLength,
            refusal: "none" as const,
          };
        }
        if (input.step === "commit") {
          upload.state = 4;
          files.set(upload.path, Uint8Array.from(upload.data));
          return {
            uploadId: Uint8Array.from(Buffer.from(id, "hex")),
            state: 4,
            received: upload.data.byteLength,
            composed: upload.data.byteLength,
            refusal: "none" as const,
            resultSha256: upload.sha256,
          };
        }
        uploads.delete(id);
        return {
          uploadId: Uint8Array.from(Buffer.from(id, "hex")),
          state: 5,
          received: 0,
          composed: 0,
          refusal: "none" as const,
        };
      },
    ),
  } as unknown as SshOwnerClientWorkspaceClient;
  return { owner, directories, files, uploads, begins, createDirectoryPaths };
}

export function executionCallbacks(
  transferId: string,
  recovery: Map<number, DirectSshUploadCheckpoint>,
  onProgress?: (sample: {
    readonly bytesDone: number;
    readonly bytesTotal: number;
    readonly filesDone: number;
    readonly filesTotal: number;
  }) => void,
) {
  return {
    transition: vi.fn(async () => undefined),
    progress: async (sample: {
      readonly bytesDone: number;
      readonly bytesTotal: number;
      readonly filesDone: number;
      readonly filesTotal: number;
      readonly savedByDelta: number;
    }) => {
      onProgress?.(sample);
      return {
        transferId,
        state: "running" as const,
        bytesDone: sample.bytesDone,
        bytesTotal: sample.bytesTotal,
        filesDone: sample.filesDone,
        filesTotal: sample.filesTotal,
        savedByDelta: sample.savedByDelta,
        warnings: [],
        published: [],
      };
    },
    publish: vi.fn(async () => undefined),
    lanes: vi.fn(),
    directSshUpload: {
      load: async (entryIndex: number) => recovery.get(entryIndex),
      save: async (checkpoint: DirectSshUploadCheckpoint) => {
        recovery.set(checkpoint.entryIndex, checkpoint);
      },
      clear: async (entryIndex: number) => {
        recovery.delete(entryIndex);
      },
    },
  };
}

export function installOwner(owner: SshOwnerClientWorkspaceClient, targetId: string): () => void {
  return registerSshOwnerProductionOwner({
    handle: { state: () => "open", target: () => owner } as never,
    descriptorFor: async () => ({
      targetId,
      kind: "structured",
      host: "example.com",
      port: 22,
      user: "user",
      identityFile: "/home/user/.ssh/id_ed25519",
      knownHostsFile: "/home/user/.ssh/known_hosts",
    }),
  });
}

export function makeSpec(transferId: string, root: string) {
  return makeResolvedTransferSpec({
    transferId,
    direction: "upload",
    kind: "directSsh",
    sources: [{ kind: "local", paths: [root] }],
    destination: {
      kind: "workspace",
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      relativePaths: ["drop"],
    },
    placement: "tree",
  });
}

export function snapshot(
  transferId: string,
  published: TransferSnapshot["published"] = [],
): TransferSnapshot {
  return {
    transferId,
    state: "paused",
    direction: "upload",
    kind: "directSsh",
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 0,
    savedByDelta: 0,
    warnings: [],
    published,
  };
}
