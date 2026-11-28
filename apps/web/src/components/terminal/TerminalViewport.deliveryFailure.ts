import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";

import { readSshErrorInfo } from "../../lib/ssh.errorInfo";

/** A terminal delivery failure: its text and the server's structured SSH details, if any. */
export interface TerminalDeliveryFailure {
  readonly message: string;
  readonly details: SshErrorDetails | null;
}

export function terminalDeliveryFailure(error: Error): TerminalDeliveryFailure {
  return { message: error.message, details: readSshErrorInfo(error)?.details ?? null };
}
