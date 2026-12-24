import { Schema } from "effect";
import { TrimmedNonEmptyString } from "../core/baseSchemas";
import { KeybindingRule, KeybindingsConfig, ResolvedKeybindingsConfig } from "./keybindings";
import { ServerConfigIssues } from "./server.providers";

export const ServerEditKeybindingsInput = Schema.Struct({
  revision: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  rules: KeybindingsConfig,
});
export type ServerEditKeybindingsInput = typeof ServerEditKeybindingsInput.Type;
export const ServerEditableKeybindings = Schema.Struct({
  ...ServerEditKeybindingsInput.fields,
  defaults: KeybindingsConfig,
});
export type ServerEditableKeybindings = typeof ServerEditableKeybindings.Type;

export const ServerUpsertKeybindingInput = KeybindingRule;
export type ServerUpsertKeybindingInput = typeof ServerUpsertKeybindingInput.Type;
export const ServerUpsertKeybindingResult = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerUpsertKeybindingResult = typeof ServerUpsertKeybindingResult.Type;
