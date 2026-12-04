import { lstat, mkdir, link, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import {
  isTransferStageComponent,
  validTransferStageOperand,
} from "../../ssh/sshOwnerClient.codec.workspace.ts";
import { DirectSshTransferError } from "./errors.ts";
import { newDirectSshStageName } from "./execution.tree.ts";
import { asTransferStageOwner } from "./stageOwner.ts";

export const stageName = newDirectSshStageName;

export async function removeOwnedLocalStage(stage: OwnedLocalStage): Promise<void> {
  const current = await lstat(stage.path).catch(() => undefined);
  if (
    !current ||
    current.isSymbolicLink() ||
    current.dev !== stage.dev ||
    current.ino !== stage.ino
  )
    return;
  await rm(stage.path, { recursive: true, force: true });
}

export async function publishLocalNoReplace(stage: string, requestedPath: string): Promise<string> {
  const parent = dirname(requestedPath);
  const name = requestedPath.slice(parent === "." ? 0 : parent.length + 1);
  const extension = posix.extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let suffix = 1; suffix <= 100; suffix++) {
    const candidateName = suffix === 1 ? name : `${stem} (${suffix})${extension}`;
    const candidate = parent === "." ? candidateName : join(parent, candidateName);
    try {
      await link(stage, candidate);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new DirectSshTransferError("DIRECT_SSH_OWNER", "No free local U1 name after 100 attempts.");
}

export interface OwnedLocalStage {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
}

export async function createLocalDirectoryStage(parent: string): Promise<OwnedLocalStage> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const stage = join(parent, stageName());
    try {
      await mkdir(stage);
      const identity = await lstat(stage);
      return { path: stage, dev: identity.dev, ino: identity.ino };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new DirectSshTransferError("DIRECT_SSH_OWNER", "Could not claim a private local stage.");
}

export async function createRemoteDirectoryStage(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  parent: string,
  signal?: AbortSignal,
  stableName?: string,
): Promise<string> {
  for (let attempt = 0; attempt < (stableName ? 1 : 8); attempt++) {
    signal?.throwIfAborted();
    const stage = posix.join(parent, stableName ?? stageName());
    const created = await asTransferStageOwner(owner).createSshOwnerWorkspaceDirectory({
      executionTargetId,
      workspaceRoot,
      relativePath: stage,
      transferStage: true,
    });
    if (created === "created") return stage;
    if (stableName && created === "alreadyExists") {
      const existing = await owner.workspaceEntryInfo({
        executionTargetId,
        workspaceRoot,
        relativePath: stage,
      });
      if (existing.kind === "directory") return stage;
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        "The existing transfer folder stage is not a directory.",
      );
    }
  }
  throw new DirectSshTransferError(
    "DIRECT_SSH_OWNER",
    "Could not claim a private remote directory stage.",
  );
}

export async function publishRemoteDirectory(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  stage: string,
  requested: string,
  signal?: AbortSignal,
): Promise<{ path: string; renamed: boolean }> {
  const parent = posix.dirname(requested);
  const name = posix.basename(requested);
  const extension = posix.extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let suffix = 1; suffix <= 100; suffix++) {
    signal?.throwIfAborted();
    const candidate = posix.join(parent, suffix === 1 ? name : `${stem} (${suffix})${extension}`);
    const result = await owner.renameWorkspaceEntry({
      executionTargetId,
      workspaceRoot,
      relativePath: stage,
      destinationPath: candidate,
    });
    if (result === "done") return { path: candidate, renamed: suffix > 1 };
    if (result !== "alreadyExists")
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        `Directory publish refused (${result}).`,
      );
  }
  throw new DirectSshTransferError(
    "DIRECT_SSH_NEST_RACE",
    "No free remote directory name after 100 attempts.",
  );
}

export async function cleanupRemoteDirectory(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  relativePath: string,
): Promise<void> {
  // The caller supplies only its uniquely claimed hidden stage root; owner deletion is recursive.
  await owner.deleteSshOwnerWorkspaceEntry({
    executionTargetId,
    workspaceRoot,
    relativePath,
    expectedDirectory: true,
    transferStage: true,
  });
}

export async function ensureRemoteDirectories(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  relativeDirectory: string,
  transferStage = false,
): Promise<void> {
  if (!relativeDirectory || relativeDirectory === ".") return;
  const segments = relativeDirectory.split("/");
  if (transferStage && !validTransferStageOperand(relativeDirectory, true)) {
    throw new DirectSshTransferError("DIRECT_SSH_OWNER", "Invalid private transfer stage path.");
  }
  let current = "";
  let stageStarted = !transferStage;
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    if (transferStage && !stageStarted) {
      if (!isTransferStageComponent(segment)) continue;
      stageStarted = true;
    }
    const result = transferStage
      ? await asTransferStageOwner(owner).createSshOwnerWorkspaceDirectory({
          executionTargetId,
          workspaceRoot,
          relativePath: current,
          transferStage: true,
        })
      : await owner.createSshOwnerWorkspaceDirectory({
          executionTargetId,
          workspaceRoot,
          relativePath: current,
        });
    if (result !== "created" && result !== "alreadyExists")
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        `Could not create remote folder ${current}.`,
      );
  }
}
