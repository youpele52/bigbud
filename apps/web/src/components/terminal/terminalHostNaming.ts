import { readTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { nameSshHostNow } from "../remote/SshTargetLine.target";

/**
 * A pane's server error text with its SSH host named: server messages say "this SSH host"
 * (value-free for traces); the pane's own execution target supplies the name.
 */
export function namePaneSshHost(text: string, threadId: string, terminalId: string): string {
  return nameSshHostNow(text, readTerminalLaunch(threadId, terminalId)?.executionTargetId);
}
