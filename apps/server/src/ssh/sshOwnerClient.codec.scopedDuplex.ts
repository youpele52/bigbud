import { posix } from "node:path";
import type { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerClientGitAdvertisementFixture {
  readonly repositoryPath: string;
  readonly sourceRef: string;
  readonly destinationRef: string;
  readonly sourceOid: string;
}

export type ScopedDuplexOpen = SshOwnerClientGitAdvertisementFixture & {
  readonly kind: "openSshOwnerGitAdvertisement";
};

const ref = /^refs\/heads\/[A-Za-z0-9._/-]+$/;

export function validateSshOwnerGitAdvertisement({
  repositoryPath,
  sourceRef,
  destinationRef,
  sourceOid,
}: SshOwnerClientGitAdvertisementFixture): SshOwnerClientGitAdvertisementFixture {
  if (
    !posix.isAbsolute(repositoryPath) ||
    repositoryPath.includes("\0") ||
    Buffer.byteLength(repositoryPath) > 4095 ||
    !ref.test(sourceRef) ||
    !ref.test(destinationRef) ||
    Buffer.byteLength(sourceRef) > 255 ||
    Buffer.byteLength(destinationRef) > 255 ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sourceOid)
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  return { repositoryPath, sourceRef, destinationRef, sourceOid };
}

export function writeScopedDuplex(operands: WireWriter, operation: ScopedDuplexOpen) {
  const { repositoryPath, sourceRef, destinationRef, sourceOid } =
    validateSshOwnerGitAdvertisement(operation);
  operands.fieldString(1, repositoryPath);
  operands.fieldString(2, sourceRef);
  operands.fieldString(3, destinationRef);
  operands.fieldString(4, sourceOid);
  return 43;
}
