import {
  SshOwnerClientStartupConfigError,
  SshOwnerClientStartupRetirementError,
  SshOwnerClientStartupTimeoutError,
  type SshOwnerClientStartupConfigDiagnostic,
} from "./sshOwnerClient.startupDiagnostic.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.ts";

/**
 * Throws the typed startup failure for a failed proof handshake. Production
 * launch uses the deadline and never masks a protocol failure with a timeout.
 *
 * @module sshOwnerClient.client.startupError
 */

interface StartupErrorPipe {
  startupTimedOut(): boolean;
  startupRetirementDiagnostic(): string | undefined;
  startupConfigDiagnostic(): SshOwnerClientStartupConfigDiagnostic | undefined;
}

export function throwSshOwnerClientStartupError(
  error: unknown,
  pipe: StartupErrorPipe,
  productionDeadlineMs?: number,
): never {
  if (pipe.startupTimedOut() && productionDeadlineMs !== undefined) {
    throw new SshOwnerClientStartupTimeoutError(productionDeadlineMs);
  }
  const retirement = pipe.startupRetirementDiagnostic();
  if (
    retirement &&
    error instanceof SshOwnerClientOwnerError &&
    error.code === "ownerUnavailable"
  ) {
    throw new SshOwnerClientStartupRetirementError(retirement);
  }
  const diagnostic = pipe.startupConfigDiagnostic();
  if (
    diagnostic &&
    error instanceof SshOwnerClientOwnerError &&
    error.code === "ownerUnavailable"
  ) {
    throw new SshOwnerClientStartupConfigError(diagnostic);
  }
  throw error;
}
