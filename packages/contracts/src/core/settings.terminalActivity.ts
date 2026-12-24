import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import { closedRecord } from "./closedSchemas";

const HookHostOverrides = closedRecord(
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  Schema.Boolean,
).check(Schema.isMaxProperties(256));

/** Server-owned: pane shells are spawned by the server, which reads this at launch. */
export const TerminalActivitySettingsFields = {
  /** Inject completion hooks for terminal agents (Claude Code, Codex) inside bigbud panes. */
  terminalAgentHooksEnabled: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  terminalHookHostOverrides: HookHostOverrides.pipe(
    Schema.withDecodingDefault(Effect.sync(() => ({}))),
  ),
};

export const TerminalActivitySettingsPatchFields = {
  terminalAgentHooksEnabled: Schema.optionalKey(Schema.Boolean),
  terminalHookHostOverrides: Schema.optionalKey(HookHostOverrides),
};
