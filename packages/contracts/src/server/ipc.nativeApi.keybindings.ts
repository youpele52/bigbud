import type * as Server from "./server.keybindings.ts";

export interface KeybindingsNativeApi {
  getEditableKeybindings: () => Promise<Server.ServerEditableKeybindings>;
  editKeybindings: (
    input: Server.ServerEditKeybindingsInput,
  ) => Promise<Server.ServerEditableKeybindings>;
}
