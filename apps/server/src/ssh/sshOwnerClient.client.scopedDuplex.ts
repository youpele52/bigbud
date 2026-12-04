import { makeSshOwnerDuplexClient } from "./sshOwnerClient.client.agentProxy.ts";
import {
  validateSshOwnerGitAdvertisement,
  type SshOwnerClientGitAdvertisementFixture,
} from "./sshOwnerClient.codec.scopedDuplex.ts";

type Channels = Parameters<typeof makeSshOwnerDuplexClient>[2];
type Execute = Parameters<typeof makeSshOwnerDuplexClient>[3];

function equal<T extends object>(actual: T, expected: T) {
  return (Object.keys(expected) as Array<keyof T>).every((key) => actual[key] === expected[key]);
}

export interface SshOwnerGitAdvertisementInput extends SshOwnerClientGitAdvertisementFixture {
  readonly executionTargetId: string;
}

/** Advertisement-only byte stream. It is not a Git push or a writable receive-pack lease. */
export function makeSshOwnerGitAdvertisement(
  targetId: string,
  fixture: SshOwnerClientGitAdvertisementFixture | undefined,
  take: Channels,
  execute: Execute,
) {
  return makeSshOwnerDuplexClient<SshOwnerGitAdvertisementInput>(
    targetId,
    (input) =>
      fixture && equal(validateSshOwnerGitAdvertisement(input), fixture)
        ? { kind: "openSshOwnerGitAdvertisement", ...fixture }
        : undefined,
    take,
    execute,
  );
}
