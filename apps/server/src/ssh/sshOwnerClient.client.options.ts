import type { SshOwnerClientSessionOptions } from "./sshOwnerClient.client.session.ts";
import { OWNER_MAJOR, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.ts";

export function copySshOwnerClientSessionOptions({
  profileBinding,
  targetId,
  sql,
  major = OWNER_MAJOR,
  profileScope,
  freshLoginOnly,
}: SshOwnerClientSessionOptions) {
  if (
    !Number.isInteger(major) ||
    major < 0 ||
    major > 0xffff_ffff ||
    profileBinding.length === 0 ||
    profileBinding.length > 128 ||
    (targetId !== undefined && (!targetId || Buffer.byteLength(targetId) > 1_024)) ||
    (profileScope !== undefined && Buffer.byteLength(profileScope) > 4_096)
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  return {
    profileBinding: Buffer.from(profileBinding),
    ...(targetId === undefined ? {} : { targetId }),
    sql,
    major,
    ...(profileScope === undefined ? {} : { profileScope }),
    ...(freshLoginOnly === undefined ? {} : { freshLoginOnly }),
  };
}
