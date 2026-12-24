// Bundled only by the opt-in desktop restart test, in an isolated renderer.
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WORKSPACE_ACCESS_METHODS as methods } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { WS_METHODS } from "@bigbud/contracts";
import { WsTransport } from "./wsTransport";

const transport = new WsTransport();
const runs: string[] = [];
const draft = document.querySelector("textarea")!;
draft.value = "retained draft";
transport.subscribe(
  (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
  async (event) => {
    if (event.type !== "welcome") return;
    const reply = await transport.request((client) => client[WS_METHODS.serverPing]({}));
    const path = new URLSearchParams(location.search).get("fixture");
    if (path) {
      const threadId = ThreadId.make("fixture-restart-draft");
      const state = await transport.request((client) => client[methods.isolation]({ threadId }));
      if (!state.available || state.selected !== !!runs.length)
        throw new Error("Unexpected durable isolation state");
      if (!runs.length) {
        const selected = await transport.request((client) =>
          client[methods.selectIsolation]({ threadId, selected: true }),
        );
        if (!selected.selected) throw new Error("Missing confirmation");
      }
      const chosen = await transport.request((client) =>
        client[methods.selectPath]({
          threadId,
          path,
          entryKind: "file",
          target: { type: "local" },
        }),
      );
      if (chosen?.entry.path !== path || chosen.entry.workspace.kind !== "path")
        throw new Error("Missing verified path");
      runs.push(runs.length ? "second" : "first");
    } else {
      if (reply.serverTime !== event.payload.projectName)
        throw new Error("Wrong backend generation");
      runs.push(event.payload.projectName);
    }
    document.title = `${runs.join(",")}:${draft.value}`;
  },
);
