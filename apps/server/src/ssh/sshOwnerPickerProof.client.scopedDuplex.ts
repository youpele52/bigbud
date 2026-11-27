import { makeProofDuplexClient } from "./sshOwnerPickerProof.client.agentProxy.ts";
import {
  validateProofGitAdvertisement,
  type PickerProofGitAdvertisementFixture,
} from "./sshOwnerPickerProof.codec.scopedDuplex.ts";

type Channels = Parameters<typeof makeProofDuplexClient>[2];
type Execute = Parameters<typeof makeProofDuplexClient>[3];

function equal<T extends object>(actual: T, expected: T) {
  return (Object.keys(expected) as Array<keyof T>).every((key) => actual[key] === expected[key]);
}

export interface ProofGitAdvertisementInput extends PickerProofGitAdvertisementFixture {
  readonly executionTargetId: string;
}

/** Advertisement-only byte stream. It is not a Git push or a writable receive-pack lease. */
export function makeProofGitAdvertisement(
  targetId: string,
  fixture: PickerProofGitAdvertisementFixture | undefined,
  take: Channels,
  execute: Execute,
) {
  return makeProofDuplexClient<ProofGitAdvertisementInput>(
    targetId,
    (input) =>
      fixture && equal(validateProofGitAdvertisement(input), fixture)
        ? { kind: "openProofGitAdvertisement", ...fixture }
        : undefined,
    take,
    execute,
  );
}
