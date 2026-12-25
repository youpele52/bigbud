import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts";
import { expect, it } from "vitest";

import { terminalSuggestionModel } from "./CommandSuggestionAi.ts";

const set = (selection: ModelSelection | null) => ({
  ...DEFAULT_SERVER_SETTINGS,
  textGenerationModelSelection: selection,
});
const codex: ModelSelection = { provider: "codex", model: "set" };
const claude: ModelSelection = { provider: "claudeAgent", model: "recent" };
const cursor: ModelSelection = { provider: "cursor", model: "unsupported" };

it("uses the set model, else the recent success in any thread, when it can suggest commands", () => {
  expect(terminalSuggestionModel(set(codex), claude)).toEqual(codex);
  expect(terminalSuggestionModel(set(null), claude)).toEqual(claude);
  expect(terminalSuggestionModel(set(cursor), claude)).toEqual(claude);
  expect(terminalSuggestionModel(set(cursor), cursor)).toBeNull();
  expect(terminalSuggestionModel(set(null))).toBeNull();
});
