import { Effect, Layer, Option } from "effect";

import { TextGeneration } from "../../git/Services/TextGeneration.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { CommandHistory } from "../commandHistory/CommandHistory.ts";
import { TerminalManager } from "../Services/Manager.ts";
import { CommandSuggestionAi, makeCommandSuggestionAi } from "./CommandSuggestionAi.ts";

/** Needs text generation, the terminal manager and settings; history is optional. */
export const CommandSuggestionAiLive = Layer.effect(
  CommandSuggestionAi,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    return yield* makeCommandSuggestionAi({
      textGeneration: yield* TextGeneration,
      terminalManager: yield* TerminalManager,
      history: Option.getOrUndefined(yield* Effect.serviceOption(CommandHistory)),
      settings: settings.getSettings,
    });
  }),
);
