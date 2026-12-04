import { posix } from "node:path";
import type { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerProviderScope {
  readonly threadId: string;
  readonly sessionEpoch: number;
  readonly cwd: string;
  readonly binaryPath: string;
  /** Pi resume only. The proof binding refuses it; the configured service bounds it. */
  readonly sessionFile?: string;
}

export type SshOwnerProviderOpenOperation =
  | (SshOwnerProviderScope & { readonly kind: "openSshOwnerCodex" })
  | (SshOwnerProviderScope & { readonly kind: "openSshOwnerPi" });
export type SshOwnerProviderProbeOperation =
  | (SshOwnerProviderScope & { readonly kind: "probeSshOwnerCodex" })
  | (SshOwnerProviderScope & { readonly kind: "probeSshOwnerPi" });

export interface SshOwnerClientProviderFixture extends SshOwnerProviderScope {
  readonly sha256: string;
}

function exactPath(value: string) {
  return (
    posix.isAbsolute(value) &&
    Buffer.byteLength(value) <= 4095 &&
    !value.includes("\0") &&
    value
      .slice(1)
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  );
}

export function copySshOwnerProviderScope({
  threadId,
  sessionEpoch,
  cwd,
  binaryPath,
  sessionFile,
}: SshOwnerProviderScope): SshOwnerProviderScope {
  if (
    !threadId ||
    threadId.length > 128 ||
    [...threadId].some((byte) => byte < "!" || byte > "~") ||
    !Number.isSafeInteger(sessionEpoch) ||
    sessionEpoch < 0 ||
    !exactPath(cwd) ||
    !exactPath(binaryPath) ||
    (sessionFile !== undefined && !exactPath(sessionFile))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  return {
    threadId,
    sessionEpoch,
    cwd,
    binaryPath,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
  };
}

export function validateProofProviderFixture(
  fixture: SshOwnerClientProviderFixture,
): SshOwnerClientProviderFixture {
  if (!/^[a-f0-9]{64}$/.test(fixture.sha256)) throw new SshOwnerClientOwnerError("invalidOperands");
  return { ...copySshOwnerProviderScope(fixture), sha256: fixture.sha256 };
}

export function writeSshOwnerProviderScope(writer: WireWriter, operation: SshOwnerProviderScope) {
  const scope = copySshOwnerProviderScope(operation);
  writer.fieldString(1, scope.threadId);
  writer.fieldUint(2, scope.sessionEpoch);
  writer.fieldString(3, scope.cwd);
  writer.fieldString(4, scope.binaryPath);
  if (scope.sessionFile !== undefined) writer.fieldString(5, scope.sessionFile);
}
