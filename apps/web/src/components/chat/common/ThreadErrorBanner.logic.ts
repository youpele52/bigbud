import { formatSshTargetPhrase, type SshTargetDescriptor } from "../../remote/SshTargetLine.logic";
import { presentSshErrorMessage } from "../../remote/SshSignIn.logic";

/**
 * The thread failure banner's copy: a remote workspace's failure names its host by display
 * name, and its message never shows a raw target id. Pure.
 */
export function threadFailureCopy(input: {
  readonly error: string;
  readonly remote: { readonly executionTargetId: string; readonly hostLabel: string } | null;
  readonly host: SshTargetDescriptor | null;
}): { readonly title: string; readonly description: string } {
  const { error, remote, host } = input;
  if (!remote) return { title: "Thread failed", description: error };
  const name = host ? formatSshTargetPhrase(host) : remote.hostLabel;
  return {
    title: `Thread failed on ${name}`,
    description: presentSshErrorMessage(error, host, remote.executionTargetId),
  };
}
