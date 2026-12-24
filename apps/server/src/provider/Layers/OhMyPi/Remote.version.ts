import type { ProviderVersion } from "../../../ssh/sshOwnerClient.codec.providerLease.ts";
import { requireSupportedOhMyPiVersion } from "./Provider.version.ts";

export function readRemoteOhMyPiProbe(result: ProviderVersion) {
  const match = /^omp\/(\d+\.\d+\.\d+)(?:\n(\/[^\r\n]+))?\n?$/u.exec(result.stdout);
  const version = match?.[1];
  if (result.code !== 0 || !version) throw new Error("Could not verify the remote omp executable.");
  requireSupportedOhMyPiVersion(version);
  return { version, directory: match?.[2] };
}
