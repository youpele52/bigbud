import { randomUUID } from "node:crypto";
import type { VoiceCommand, VoiceState } from "@bigbud/contracts/voice";
import type { WebContents } from "electron";
import { authorizedHandle } from "../window/ipcAuthorization";

export const voiceRoles = ["main", "compact-chat"] as const;
export function registerVoiceIpc(
  state: (sender: WebContents) => VoiceState,
  command: (sender: WebContents, cmd: VoiceCommand, current: () => boolean) => Promise<void>,
) {
  const tokens = new WeakMap<WebContents, string>();
  authorizedHandle("voice:state", voiceRoles, ({ sender }) => {
    let token = tokens.get(sender);
    if (!token) {
      token = randomUUID();
      tokens.set(sender, token);
      sender.once("did-start-navigation", function invalidate(_event, _url, inPlace, mainFrame) {
        if (mainFrame && !inPlace) tokens.delete(sender);
        else if (!sender.isDestroyed()) sender.once("did-start-navigation", invalidate);
      });
    }
    return { token, state: state(sender) };
  });
  authorizedHandle("voice:command", voiceRoles, ({ sender }, cmd: VoiceCommand, token: unknown) => {
    const current = () =>
      typeof token === "string" && !sender.isDestroyed() && tokens.get(sender) === token;
    if (!current()) throw new Error("Voice window has changed.");
    return command(sender, cmd, current);
  });
}
