import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type { ServerEditKeybindingsInput } from "@bigbud/contracts/server/server.keybindings.ts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";

import type { WsRpcContext } from "./wsRpcContext.ts";
import { makeServerWsRpcHandlers } from "./wsRpcHandlers.server.ts";

it.effect("routes editable keybinding reads and edits to the keybindings service", () =>
  Effect.gen(function* () {
    const snapshot = {
      revision: "sha256:revision",
      rules: [{ key: "mod+j", command: "terminal.toggle" as const }],
      defaults: [{ key: "mod+j", command: "terminal.toggle" as const }],
    };
    const editRules = vi.fn((input: ServerEditKeybindingsInput) =>
      Effect.succeed({ ...snapshot, ...input }),
    );
    const handlers = makeServerWsRpcHandlers({
      keybindings: {
        getEditableSnapshot: Effect.succeed(snapshot),
        editRules,
      },
    } as unknown as WsRpcContext);
    const input = { revision: snapshot.revision, rules: snapshot.rules };

    assert.deepStrictEqual(yield* handlers[WS_METHODS.serverGetEditableKeybindings]({}), snapshot);
    assert.deepStrictEqual(yield* handlers[WS_METHODS.serverEditKeybindings](input), snapshot);
    assert.deepStrictEqual(editRules.mock.calls[0]?.[0], input);
  }),
);
