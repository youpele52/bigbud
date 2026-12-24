import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Migration0220 from "../../persistence/Migrations/220_TerminalCommandHistory.ts";
import * as NodeSqliteClient from "../../persistence/NodeSqliteClient.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { CommandHistory } from "./CommandHistory.ts";
import { CommandHistoryLive } from "./CommandHistory.live.ts";

const layer = CommandHistoryLive.pipe(
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(NodeSqliteClient.layerMemory()),
);

it.effect("follows the history setting and starts a new generation when it changes", () =>
  Effect.gen(function* () {
    yield* Migration0220;
    const history = yield* CommandHistory;
    const settings = yield* ServerSettingsService;
    assert.isTrue(history.enabled());
    yield* history.record({ scope: "local", command: "ls", source: "screen" });
    const known = history.revision("local");
    yield* settings.updateSettings({ terminalCommandSuggestionsWithShellSuggestions: "fill-gaps" });
    assert.equal(history.revision("local"), known, "other settings keep the revision");
    yield* settings.updateSettings({ terminalCommandHistorySuggestions: false });
    assert.isFalse(history.enabled());
    yield* settings.updateSettings({ terminalCommandHistorySuggestions: true });
    assert.notEqual(history.revision("local"), known);
    assert.deepEqual((yield* history.list("local", known)).full, ["ls"]);
  }).pipe(Effect.provide(layer)),
);
