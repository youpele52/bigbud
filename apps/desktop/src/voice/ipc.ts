import type { VoiceCommand, VoiceState } from "@bigbud/contracts/voice";
import type { WebContents } from "electron";
import { authorizedHandle } from "../window/ipcAuthorization";

export const voiceRoles = ["main", "compact-chat"] as const;
export function registerVoiceIpc(
  state: (sender: WebContents) => VoiceState,
  command: (sender: WebContents, cmd: VoiceCommand) => Promise<void>,
) {
  authorizedHandle("voice:state", voiceRoles, ({ sender }) => state(sender));
  authorizedHandle("voice:command", voiceRoles, ({ sender }, cmd: VoiceCommand) =>
    command(sender, cmd),
  );
}
