import type { ServerEditableKeybindings } from "@bigbud/contracts/server/server.keybindings.ts";
import { describe, expect, it } from "vitest";

import { rpcClientMock } from "./wsNativeApi.test.helpers";

describe("wsNativeApi — keybindings", () => {
  it("forwards editable keybinding reads and edits to the server RPC client", async () => {
    const snapshot: ServerEditableKeybindings = {
      revision: "sha256:revision",
      rules: [{ key: "mod+j", command: "terminal.toggle" }],
      defaults: [{ key: "mod+j", command: "terminal.toggle" }],
    };
    rpcClientMock.server.getEditableKeybindings.mockResolvedValue(snapshot);
    rpcClientMock.server.editKeybindings.mockResolvedValue(snapshot);
    const { createWsNativeApi } = await import("./wsNativeApi");
    const api = createWsNativeApi();
    const input = { revision: snapshot.revision, rules: snapshot.rules };

    await expect(api.server.getEditableKeybindings()).resolves.toEqual(snapshot);
    await expect(api.server.editKeybindings(input)).resolves.toEqual(snapshot);
    expect(rpcClientMock.server.getEditableKeybindings).toHaveBeenCalledWith();
    expect(rpcClientMock.server.editKeybindings).toHaveBeenCalledWith(input);
  });
});
