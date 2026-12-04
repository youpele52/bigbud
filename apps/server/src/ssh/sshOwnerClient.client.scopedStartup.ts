import {
  validateSshOwnerStageScope,
  type SshOwnerDeploymentStageScope,
} from "./sshOwnerClient.codec.deployment.ts";
import {
  validateSshOwnerGitAdvertisement,
  type SshOwnerClientGitAdvertisementFixture,
} from "./sshOwnerClient.codec.scopedDuplex.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import {
  trackedPushStartupArgs,
  type TrackedPushStartup,
} from "./sshOwnerClient.codec.trackedPush.ts";

export interface ScopedSshOwnerStartupOptions {
  readonly gitAdvertisementFixture?: SshOwnerClientGitAdvertisementFixture;
  readonly trackedPushFixture?: TrackedPushStartup;
  readonly posixPickerMaster?: true;
  readonly posixPickerCancellation?: true;
  readonly posixWorkspaceSnapshotCancellation?: true;
  readonly posixMuxPickerCancellation?: true;
  readonly posixSyntheticPasswordFixture?: true;
  readonly deploymentStageFixture?: SshOwnerDeploymentStageScope & { readonly root: string };
}

export function scopedSshOwnerStartup(options: ScopedSshOwnerStartupOptions) {
  const git =
    options.gitAdvertisementFixture &&
    validateSshOwnerGitAdvertisement(options.gitAdvertisementFixture);
  const stage =
    options.deploymentStageFixture && validateSshOwnerStageScope(options.deploymentStageFixture);
  const pickerCancellation =
    options.posixPickerCancellation === true ||
    options.posixMuxPickerCancellation === true ||
    options.posixWorkspaceSnapshotCancellation === true;
  const count =
    Number(Boolean(git)) +
    Number(Boolean(stage)) +
    Number(options.trackedPushFixture !== undefined) +
    Number(options.posixPickerMaster === true) +
    Number(options.posixPickerCancellation === true) +
    Number(options.posixWorkspaceSnapshotCancellation === true) +
    Number(options.posixMuxPickerCancellation === true) +
    Number(options.posixSyntheticPasswordFixture === true);
  if (
    count > 1 ||
    ((git || stage || options.trackedPushFixture) && process.platform !== "linux") ||
    ((options.posixPickerMaster === true || options.posixPickerCancellation === true) &&
      process.platform !== "darwin") ||
    (options.posixWorkspaceSnapshotCancellation === true &&
      process.platform !== "darwin" &&
      !(process.platform === "linux" && process.arch === "arm64")) ||
    // The owned mux lane is also ported to the private Linux fixture.
    (options.posixMuxPickerCancellation === true &&
      process.platform !== "darwin" &&
      process.platform !== "linux") ||
    (options.posixSyntheticPasswordFixture === true && process.platform !== "linux")
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  const args: string[] = options.trackedPushFixture
    ? trackedPushStartupArgs(options.trackedPushFixture)
    : [];
  if (options.posixPickerMaster) args.push("--posix-picker-master");
  if (options.posixPickerCancellation) args.push("--posix-cancellable-picker");
  if (options.posixWorkspaceSnapshotCancellation)
    args.push("--posix-cancellable-workspace-snapshot");
  if (options.posixMuxPickerCancellation) args.push("--posix-cancellable-mux-picker");
  if (options.posixSyntheticPasswordFixture) args.push("--posix-synthetic-password-picker");
  if (git)
    args.push(
      "--git-advertisement-fixture",
      git.repositoryPath,
      git.sourceRef,
      git.destinationRef,
      git.sourceOid,
    );
  if (stage && options.deploymentStageFixture) {
    const { root } = options.deploymentStageFixture;
    if (!/^\/tmp\/bigbud-picker-linux-[A-Za-z0-9]{1,64}\/deployment-graphs$/.test(root))
      throw new SshOwnerClientOwnerError("invalidOperands");
    args.push(
      "--deployment-stage-fixture",
      root,
      stage.requestId,
      stage.installName,
      stage.archiveSha256,
      stage.manifestSha256,
    );
  }
  return { git, stage, pickerCancellation, args };
}
