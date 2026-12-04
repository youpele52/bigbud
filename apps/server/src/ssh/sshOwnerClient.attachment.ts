import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";

import { assertPrivateDirectory } from "../terminal-host/localTerminalHost.fs.ts";
import { SshOwnerClientOwnerError, PROOF_TOKEN_BYTES } from "./sshOwnerClient.codec.ts";
import { encodeAttachHello, encodeAttachProbe } from "./sshOwnerClient.codec.attach.ts";
import {
  allocateSshOwnerDiagnosticConnectionId,
  reportSshOwnerDiagnostic,
} from "./sshOwnerDiagnostics.ts";
import {
  connectSshOwnerClientPipe,
  type SshOwnerClientDiagnosticPipe,
  type SshOwnerClientPipe,
} from "./sshOwnerClient.pipe.ts";

export interface SshOwnerClientAttachment {
  readonly socketPath: string;
  readonly capability: Uint8Array;
}

const MAX_SOCKET_PATH_BYTES = process.platform === "linux" ? 107 : 103;

export function copySshOwnerClientAttachment({ socketPath, capability }: SshOwnerClientAttachment) {
  if (
    (process.platform !== "darwin" && process.platform !== "linux") ||
    !isAbsolute(socketPath) ||
    normalize(socketPath) !== socketPath ||
    socketPath.endsWith("/") ||
    socketPath.includes("\0") ||
    Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES ||
    capability.length !== PROOF_TOKEN_BYTES
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  return { socketPath, capability: Buffer.from(capability) };
}

export async function assertPrivateSshOwnerClientSocketDirectory(socketPath: string) {
  try {
    const parent = dirname(socketPath);
    await assertPrivateDirectory(parent);
    const canonicalParent = await realpath(parent);
    const uid = process.geteuid?.();
    // Match the native fixture: system aliases are allowed; insecure ancestors are not.
    let directory = canonicalParent;
    for (;;) {
      const stat = await lstat(directory);
      if (
        !stat.isDirectory() ||
        (stat.uid !== uid && stat.uid !== 0) ||
        ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0) ||
        (directory === canonicalParent && (stat.uid !== uid || (stat.mode & 0o777) !== 0o700))
      )
        throw new SshOwnerClientOwnerError("invalidOperands");
      const next = dirname(directory);
      if (next === directory) break;
      directory = next;
    }
    const canonicalPath = join(canonicalParent, basename(socketPath));
    if (Buffer.byteLength(canonicalPath) > MAX_SOCKET_PATH_BYTES)
      throw new SshOwnerClientOwnerError("invalidOperands");
    return canonicalPath;
  } catch {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
}

export async function connectSshOwnerClientAttachment(
  socketPath: string,
): Promise<SshOwnerClientDiagnosticPipe> {
  const connectionId = allocateSshOwnerDiagnosticConnectionId();
  let canonicalPath: string;
  try {
    canonicalPath = await assertPrivateSshOwnerClientSocketDirectory(socketPath);
  } catch (error) {
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId,
      state: "socketValidationFailed",
    });
    throw error;
  }
  const stat = await lstat(canonicalPath).catch(() => {
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId,
      state: "socketUnavailable",
    });
    throw new SshOwnerClientOwnerError("ownerUnavailable");
  });
  if (!stat.isSocket() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600) {
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId,
      state: "socketInvalid",
    });
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  reportSshOwnerDiagnostic({
    kind: "attachmentState",
    connectionId,
    state: "socketValidated",
  });
  try {
    return connectSshOwnerClientPipe(canonicalPath, connectionId);
  } catch {
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId,
      state: "socketUnavailable",
    });
    throw new SshOwnerClientOwnerError("ownerUnavailable");
  }
}

export async function exchangeSshOwnerClientAttachmentHello(
  pipe: SshOwnerClientPipe,
  capability: Uint8Array,
  profileBinding: Uint8Array,
  major: number,
  expectedIdentity?: Uint8Array,
  refuseMatchingArtifact = false,
) {
  const clientNonce = randomBytes(PROOF_TOKEN_BYTES);
  const challenge = await pipe.exchange(encodeAttachProbe(clientNonce, expectedIdentity));
  if (challenge.kind !== "attachChallenge") throw new SshOwnerClientOwnerError("protocolError");
  // An owner that cannot report its artifact identity cannot be verified: never adopt it.
  // A different identity still completes authentication, so the owner itself refuses
  // typed (82) and retires, letting this backend start its own owner.
  if (expectedIdentity !== undefined && challenge.ownerIdentity.length === 0)
    throw new SshOwnerClientOwnerError("ownerArtifactMismatch");
  const { serverNonce, proof } = challenge;
  const computeProof = (role: "server" | "client") =>
    createHmac("sha256", capability)
      .update(`bigbud.ssh-owner.proof-${role}.v1\0`, "ascii")
      .update(profileBinding)
      .update(clientNonce)
      .update(serverNonce)
      .digest();
  if (!timingSafeEqual(proof, computeProof("server"))) {
    throw new SshOwnerClientOwnerError("operationDenied");
  }
  if (
    refuseMatchingArtifact &&
    expectedIdentity !== undefined &&
    Buffer.from(challenge.ownerIdentity).equals(Buffer.from(expectedIdentity))
  ) {
    throw new SshOwnerClientOwnerError("profileMismatch");
  }
  return pipe.exchange(encodeAttachHello(profileBinding, major, computeProof("client")));
}
