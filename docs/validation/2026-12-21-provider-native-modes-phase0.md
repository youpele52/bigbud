# Provider-Native Modes: Phase 0 Live Evidence

**Date:** 21 December 2026
**Plan:** [Provider-native modes plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-21-provider-native-modes-plan.md), Phase 0
**Host:** macOS 27.3 (Darwin 27.3.0, build 26C62), arm64
**Raw outputs:** kept outside the repository in `/tmp/bigbud-modes-phase0.9S3O/` (probe scripts `*-probe.mjs`, raw JSON-RPC logs `*.jsonl`, summaries `*.json`, generated Codex schemas `schema-<version>/`). Not committed.

No model turn was sent to any provider. Every session ran in a throwaway working directory under the scratch directory, and every process the probes spawned was stopped afterwards (checked with `pgrep` / `lsof` on the scratch path). Credentials, account names and the local OpenCode server password are not recorded.

## CLI and SDK versions

| Provider    | `--version` output                  | SDK / transport used by the probe                                                                          |
| ----------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Codex       | `codex-cli 0.177.4`                 | `codex app-server` stdio JSON-RPC; also `@openai/codex@0.164.0` and `@0.166.0` via `npx` (npm cache)       |
| Claude      | `2.1.353 (Claude Code)`             | `@anthropic-ai/claude-agent-sdk` 0.3.352, `pathToClaudeCodeExecutable` = `claude` on PATH                  |
| Cursor      | `2026.11.22-e9042b2`                | ACP over stdio (`cursor-agent --trust acp`)                                                                |
| Devin       | `devin 3000.17.20 (5f23852263c1)`   | ACP over stdio (`devin acp`); `agentInfo.version` 3000.17.20                                               |
| Antigravity | `1.6.1`                             | ACP over stdio (`agy acp --gemini-dir <tmp profile> --app-data-dir antigravity-acp`)                       |
| OpenCode    | `opencode v2.6.6`                   | `@opencode/client` 2.6.4 against `opencode serve --hostname=127.0.0.1 --port=<free>`                       |
| Copilot     | `GitHub Copilot CLI 1.0.69` (PATH)  | `@github/copilot-sdk` 1.0.28 with its default bundled runtime `@github/copilot` 1.0.105                    |
| Muse        | `Muse Code 1.4.25 (1.4.25-R9361.1)` | `@muse-code/sdk` 1.4.14 `spawnMspConnection`; host reports `serverInfo` `{name: "muse", version: "1.5.1"}` |
| Pi          | `1.10.0`                            | Type inspection only                                                                                       |

## ACP agents: Cursor, Devin, Antigravity

**Script:** `/tmp/bigbud-modes-phase0.9S3O/acp-probe.mjs`. Sequence per agent: `initialize` (`protocolVersion: 1`, `fs` read/write false, `terminal: false`, `clientInfo {name: "bigbud"}`), `authenticate` where bigbud does (Cursor `cursor_login`, Antigravity `oauth-personal`; Devin none), `session/new {cwd: <tmp>, mcpServers: []}`, then (a) `session/set_config_option {sessionId, configId: "mode", value: <plan id>}` and (b) `session/set_mode {sessionId, modeId: <a different non-plan id>}`, waiting 1.5 s after each for `session/update` notifications. Method names from `/Users/youpele/DevWorld/bigbud/packages/effect-acp/src/_generated/meta.gen.ts`.

Spawn inputs mirrored the adapters:

- Cursor: `cursor-agent --trust acp`, `clientCapabilities._meta.parameterizedModelPicker: true` (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/acp/CursorAcpSupport.ts:39-48`, `/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Cursor/Provider.shared.ts:19-23`).
- Devin: `devin acp` (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/acp/DevinAcpSupport.ts:34-43`).
- Antigravity: `agy acp --gemini-dir <tmp profile> --app-data-dir antigravity-acp` with `GEMINI_*`, `GOOGLE_*`, `CLOUDSDK_*`, `GCLOUD_*`, `AGY_*`, `SSH_*`, `BROWSER` dropped and `GEMINI_HOME=<tmp profile>`, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, fake `SSH_CONNECTION` (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/acp/AntigravityAcpSupport.env.ts:70-114`). A fresh throwaway profile, not bigbud's.

### Cursor

```json
"modes": { "currentModeId": "agent", "availableModes": [
  { "id": "agent", "name": "Agent", "description": "Full agent capabilities with tool access" },
  { "id": "plan",  "name": "Plan",  "description": "Read-only mode for planning and designing before implementation" },
  { "id": "ask",   "name": "Ask",   "description": "Q&A mode - no edits or command execution" } ] }
```

`configOptions` (model values trimmed; 57 models offered):

| id        | category        | type   | currentValue      | values                                                    |
| --------- | --------------- | ------ | ----------------- | --------------------------------------------------------- |
| `mode`    | `mode`          | select | `agent`           | `agent`, `plan`, `ask` (same names/descriptions as above) |
| `model`   | `model`         | select | `claude-opus-5-5` | `default` "Auto", `grok-4.7`, `composer-2.5`, …           |
| `context` | `model_config`  | select | `300k`            | `300k`, `1m`                                              |
| `effort`  | `thought_level` | select | `medium`          | `low`, `medium`, `high`, `xhigh`, `max`                   |
| `fast`    | `model_config`  | select | `false`           | `false` "Off", `true` "Fast"                              |

(a) `session/set_config_option {configId: "mode", value: "plan"}` → success, result `{ "configOptions": [...] }` with `mode.currentValue: "plan"`. Notification: `{ "sessionUpdate": "current_mode_update", "currentModeId": "plan" }` (no `config_option_update`).

(b) `session/set_mode {modeId: "agent"}` → `{}`. Notification: `{ "sessionUpdate": "current_mode_update", "currentModeId": "agent" }`.

### Devin

`initialize`: `agentInfo {name: "affogato", title: "Devin Agent", version: "3000.17.20"}`, `authMethods: ["devin-browser"]` (not called, as in bigbud).

```json
"modes": { "currentModeId": "accept-edits", "availableModes": [
  { "id": "accept-edits", "name": "Code" }, { "id": "smart", "name": "Smart" },
  { "id": "ask", "name": "Ask" }, { "id": "plan", "name": "Plan" },
  { "id": "bypass", "name": "Bypass Permissions" } ] }
```

`availableModes` carry no descriptions; the `mode` config option does:

| id      | category | type   | currentValue   | values                                                                                                                                                                                                                                                                                                                            |
| ------- | -------- | ------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`  | `mode`   | select | `accept-edits` | `accept-edits` "Code" (Write and edit code), `smart` "Smart" (Auto-approve actions the model judges safe), `ask` "Ask" (Answer questions without code changes), `plan` "Plan" (Plan changes before implementing), `bypass` "Bypass Permissions" (Auto-approve all tool calls unless your organization's policy requires approval) |
| `model` | `model`  | select | `swe-1-6-slow` | `swe-2-flash-medium`, `swe-1-6-slow`                                                                                                                                                                                                                                                                                              |

Option entries also carry `_meta["cognition.ai/icon"]` (`code`, `sparkles`, `message-circle`, `file-text`, `shield-off`). The config option's `name` is "Session Mode".

(a) `set_config_option {configId: "mode", value: "plan"}` → success, `configOptions` with `mode.currentValue: "plan"`. Notifications: `config_option_update` (full `configOptions`, mode `plan`) then `{ "sessionUpdate": "current_mode_update", "currentModeId": "plan" }`.

(b) `set_mode {modeId: "accept-edits"}` → `{}`. Notifications: `config_option_update` (mode `accept-edits`) then `current_mode_update` `accept-edits`.

After `session/new` Devin also emits many `_cognition.ai/output` and `_cognition.ai/mcp/serversChanged` extension notifications, then `config_option_update`, `current_mode_update`, `session_info_update`, `available_commands_update`.

### Antigravity

`initialize`: `agentInfo {name: "Antigravity ACP Server", version: "1.6.1"}`, `authMethods: ["oauth-personal", "gemini-api-key", "agent-platform"]`; `authenticate oauth-personal` succeeded on a fresh profile (keyring sign-in).

```json
"modes": { "currentModeId": "default", "availableModes": [
  { "id": "default",      "name": "Default",      "description": "Ask before edits and commands, per your permission settings." },
  { "id": "accept-edits", "name": "Accept edits", "description": "Approve file edits in the workspace without asking." },
  { "id": "auto",         "name": "Auto",         "description": "Approve edits and safe commands; ask before irreversible actions." },
  { "id": "plan",         "name": "Plan",         "description": "Plan carefully before executing a task." } ] }
```

| id              | category        | type   | currentValue    | values                                                            |
| --------------- | --------------- | ------ | --------------- | ----------------------------------------------------------------- |
| `model`         | `model`         | select | `gemini-helium` | `gemini-helium`, `gemini-4-hydrogen`                              |
| `thought_level` | `thought_level` | select | `high`          | `low`, `medium`, `high`, `xhigh` "Extra"                          |
| `mode`          | `mode`          | select | `default`       | `default`, `accept-edits`, `auto`, `plan` (descriptions as above) |

(a) `set_config_option {configId: "mode", value: "plan"}` → success, `configOptions` with mode `plan`. Notifications: `current_mode_update` `plan`, then `config_option_update` (full list).

(b) `set_mode {modeId: "default"}` → `{}`. Notifications: `current_mode_update` `default`, then `config_option_update`.

### ACP verdicts

- **Verified:** all three agents advertise both `modes.availableModes` and a `mode` config option with category `mode`, and the id sets are identical between the two in each agent.
- **Verified:** all three accept both `session/set_config_option` with `configId: "mode"` and `session/set_mode`; the plan's "known defect" (bigbud only sends `set_config_option("mode")`) does not break any of these three CLI versions. None of them advertises legacy modes only.
- **Verified:** every accepted change emits `current_mode_update`; Devin and Antigravity also emit `config_option_update`, Cursor does not.
- **Not verified:** rejection behaviour for an unknown mode id on Cursor and Devin (not sent). Antigravity's `-32602 "Unknown mode: yolo"` is recorded in `/Users/youpele/DevWorld/bigbud/docs/validation/antigravity-acp-qualification-2026-12-21.md`.
- **Not verified:** whether a mode switch is honoured by the next turn (needs a model turn).

## Codex

**Script:** `/tmp/bigbud-modes-phase0.9S3O/codex-probe.mjs`. Handshake mirrors `buildCodexInitializeParams` (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/codexAppServer.ts:76-87`): `initialize {clientInfo: {name: "bigcode_desktop", title: "bigbud Desktop", version: "0.1.0"}, capabilities: {experimentalApi: true}}`, `initialized` notification, then `collaborationMode/list {}` and `permissionProfile/list {cwd: <tmp>}`. No thread was started.

Schemas: `codex app-server generate-json-schema --experimental --out <tmp>` for 0.177.4 (installed) and, from the scratch directory, `npx -y @openai/codex@0.164.0 …` and `npx -y @openai/codex@0.166.0 …` (`npx … --version` printed `codex-cli 0.164.0` / `codex-cli 0.166.0`). The live calls for 0.164.0 / 0.166.0 spawned `node <npm cache>/@openai/codex/bin/codex.js app-server` directly.

Live response, identical byte-for-byte on 0.164.0, 0.166.0 and 0.177.4:

```json
"collaborationMode/list": { "data": [
  { "name": "Plan",    "mode": "plan",    "model": null, "reasoning_effort": "medium" },
  { "name": "Default", "mode": "default", "model": null, "reasoning_effort": null } ] }
"permissionProfile/list": { "data": [
  { "id": ":read-only",          "description": null, "allowed": true },
  { "id": ":workspace",          "description": null, "allowed": true },
  { "id": ":danger-full-access", "description": null, "allowed": true } ], "nextCursor": null }
```

Schema facts (same in all three versions): `CollaborationModeListParams` is `{}` and documented "EXPERIMENTAL - list collaboration mode presets"; `PermissionProfileListParams` takes optional `cursor`, `cwd`, `limit`; `ThreadStartParams` has `approvalPolicy`, `permissions`, `sandbox`; `TurnStartParams` has `approvalPolicy`, `collaborationMode`, `permissions`.

Verdicts:

- **Verified:** `collaborationMode/list` and `permissionProfile/list` exist in the generated schemas of 0.164.0 and 0.166.0 and answer live on both qualified versions (and on 0.177.4) with the responses above.
- **Verified:** the only collaboration modes are `plan` and `default`; the only built-in permission profiles are `:read-only`, `:workspace`, `:danger-full-access` (no user-defined profiles on this host).
- **Not verified:** selecting a profile via the `permissions` field on `thread/start` / `turn/start` (needs a thread; a turn costs quota).

## Copilot

**Script:** `/tmp/bigbud-modes-phase0.9S3O/copilot-probe.mjs`. `new CopilotClient({workingDirectory: <tmp>, logLevel: "error"})` (default bundled runtime, as bigbud uses when no binary is configured), `createSession({workingDirectory, streaming: true, onPermissionRequest: deny})`, no prompt. Call shapes from `/Users/youpele/DevWorld/bigbud/apps/server/node_modules/@github/copilot-sdk/dist/generated/rpc.d.ts:35620-35635` (`mode.get(): Promise<SessionMode>`, `mode.set(ModeSetRequest): Promise<ModeSetResult>`). The session was deleted afterwards.

| Call                              | Result                                                                                        | Event within 1 s                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `mode.get()`                      | `"interactive"`                                                                               | none                                                                           |
| `mode.set({mode: "plan"})`        | `{"status": "unchanged", "modelChanged": false, "modeApplied": true}`                         | `session.mode_changed {"previousMode": "interactive", "newMode": "plan"}`      |
| `mode.get()`                      | `"plan"`                                                                                      | none                                                                           |
| `mode.set({mode: "autopilot"})`   | `{"status": "unchanged", "modelChanged": false, "modeApplied": true}`                         | `session.mode_changed {"previousMode": "plan", "newMode": "autopilot"}`        |
| `mode.get()`                      | `"autopilot"`                                                                                 | none                                                                           |
| `mode.set({mode: "interactive"})` | `{"status": "unchanged", "modelChanged": false, "modeApplied": true}`                         | `session.mode_changed {"previousMode": "autopilot", "newMode": "interactive"}` |
| `mode.get()`                      | `"interactive"`                                                                               | none                                                                           |
| `mode.set({mode: "yolo"})`        | rejects: `unknown variant \`yolo\`, expected one of \`interactive\`, \`plan\`, \`autopilot\`` | none                                                                           |

`status: "unchanged"` refers to the model switch, not the mode; `modeApplied: true` is the mode signal.

Verdicts:

- **Verified:** `mode.set` to `plan` and `autopilot` (and back to `interactive`) is honoured, confirmed by `mode.get`, and `session.mode_changed` fires for each change.
- **Not verified:** behaviour inside a turn (for example whether autopilot still calls `onPermissionRequest`).

## Claude

**Script:** `/tmp/bigbud-modes-phase0.9S3O/claude-probe.mjs`. `query()` with a streaming input iterable that yields nothing, `settingSources: []`, `permissionMode: "default"`, `canUseTool` denying, run twice: without and with `allowDangerouslySkipPermissions: true`. After `initializationResult()` it called `setPermissionMode` for each mode in order, then aborted.

Types (`/Users/youpele/DevWorld/bigbud/apps/server/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`): `PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'` (line 2831); `setPermissionMode(mode): Promise<SDKControlSetPermissionModeResponse | undefined>` (line 3505), where the response is `{ mode?: PermissionMode }` and "resolves with the permission mode now in effect … rejects where the mode is refused" (lines 3494-3505, 6309-6314).

`initializationResult()` (no prompt): `claude_code_version: "2.1.353"`, `current_permission_mode: "default"`, 14 models. No `system/init` message arrived without a prompt; each change instead produced a `system/status` message carrying `permissionMode`.

| Mode                | Started without `allowDangerouslySkipPermissions`                                                                                   | Started with it                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `acceptEdits`       | `{"mode": "acceptEdits"}`                                                                                                           | `{"mode": "acceptEdits"}`       |
| `plan`              | `{"mode": "plan"}`                                                                                                                  | `{"mode": "plan"}`              |
| `auto`              | `{"mode": "auto"}`                                                                                                                  | `{"mode": "auto"}`              |
| `dontAsk`           | `{"mode": "dontAsk"}`                                                                                                               | `{"mode": "dontAsk"}`           |
| `bypassPermissions` | rejects: "Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions" | `{"mode": "bypassPermissions"}` |
| `default`           | `{"mode": "default"}`                                                                                                               | `{"mode": "default"}`           |

Every accepted call was followed by `{"type": "system", "subtype": "status", "permissionMode": "<mode>"}`.

Verdicts:

- **Verified:** this account can enter `auto` (the CLI answered `mode: "auto"`, not a fallback), plus `acceptEdits`, `plan`, `dontAsk`, `default`.
- **Verified:** `bypassPermissions` is only reachable when the query was started with `allowDangerouslySkipPermissions: true`; otherwise `setPermissionMode` rejects with the message above.
- **Verified:** `setPermissionMode` returns the applied mode for each value on Claude Code 2.1.353, and a `system/status` message reports each change.
- **Not verified:** whether `auto`'s classifier actually runs on a tool call (needs a turn).

## OpenCode

**Script:** `/tmp/bigbud-modes-phase0.9S3O/opencode-probe.mjs`. `opencode serve --hostname=127.0.0.1 --port=<free>` in a scratch cwd with `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` pointed at scratch directories (user config `~/.config/opencode` still read; bigbud's private OpenCode profile was not used). Basic auth `opencode:<printed password>` as in bigbud's fixtures. Client `OpenCode.make({baseUrl, headers})`, then `agent.list({location: {directory}})`.

Cold-start finding: the first `agent.list` / `GET /api/agent` after the server started returned `{"location": {...}, "data": []}`; repeated calls a few seconds later returned the full list. An adapter must not treat a first empty list as "no agents".

Agents (`AgentInfo.mode` is `"subagent" | "primary" | "all"`):

| id           | name       | mode     | hidden |
| ------------ | ---------- | -------- | ------ |
| `build`      | Build      | primary  | false  |
| `plan`       | Plan       | primary  | false  |
| `general`    | General    | subagent | false  |
| `explore`    | Explore    | subagent | false  |
| `compaction` | Compaction | primary  | true   |
| `title`      | Title      | primary  | true   |
| `summary`    | Summary    | primary  | true   |

Plus 18 agents from the user's own OpenCode config: two `primary` non-hidden (`babysitter`, `review-fixer`) and 16 `subagent`. Descriptions: `build` "The default agent. Executes tools based on configured permissions."; `plan` "Read-only agent for exploring the codebase and planning work before im…" (truncated in capture).

Selecting an agent (types from `/Users/youpele/DevWorld/bigbud/apps/server/node_modules/@opencode/client/dist/promise/generated/types.d.ts`):

- `SessionPromptInput` (line 5060) has **no `agent` field**; it has `agents?: [{name, mention?}]`, which are @-mentions, not the session's primary agent.
- `SessionCreateInput.agent?: string | null` (line 4983) and `session.switchAgent({sessionID, agent})` (types line 5026, client line 319) select the primary agent; an event `session.agent.selected` and a message type `agent-switched` exist.
- Live, no turn: `session.create({agent: "plan"})` returned `agent: "plan"`; `switchAgent({agent: "build"})` returned void and `session.get` then showed `agent: "build"`; **`switchAgent({agent: "not-an-agent"})` also returned void and `session.get` showed `agent: "not-an-agent"`** (no validation). The session was removed afterwards.

Verdicts:

- **Verified:** non-hidden primary agents are `build` and `plan` (plus user-configured primaries); hidden system agents must be filtered by `hidden`.
- **Refuted (plan wording):** `session.prompt` does not accept an `agent` field in `@opencode/client` 2.6.4. Use `session.create({agent})` / `session.switchAgent`.
- **Verified:** `switchAgent` does not validate the id; bigbud must validate against `agent.list` before switching.
- **Not verified:** that a turn under `plan` honours the current bigbud permission ruleset (needs a turn).

## Muse

**Script:** `/tmp/bigbud-modes-phase0.9S3O/muse-probe.mjs`, replicating `/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Muse/Client.lifecycle.ts:50-90` (`muse serve --trust-workspace`, `MUSE_NO_AUTO_UPDATE=1`, `initialize {clientInfo: {name: "bigbud"}, capabilities: {experimentalApi: true, requestedCapabilities: ["sessionMcp"], userInputDialogs: true}}`) and `/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Muse/Provider.discovery.ts:180` (`permissionProfile/list {}`). No session was created.

`initialize`: `grantedCapabilities: ["sessionMcp"]`, `sessionDurability: "durable"`, `sandboxAvailability: "available"`.

```json
{
  "profiles": [
    {
      "profileId": ":read-only",
      "label": "Read only",
      "description": "Reads files only.",
      "reviewerAuthority": "human",
      "available": true
    },
    {
      "profileId": ":ask-me",
      "label": "Ask me",
      "description": "Edits workspace and temporary files; requires approval for protected writes, new network targets, and other restricted actions.",
      "reviewerAuthority": "human",
      "available": true
    },
    {
      "profileId": ":auto-review",
      "label": "Auto-review",
      "description": "Same access as Ask me; AI reviews eligible actions; trusted permission hooks may decide approval requests first.",
      "reviewerAuthority": "autoReview",
      "available": true
    },
    {
      "profileId": ":unrestricted",
      "label": "Unrestricted",
      "description": "No filesystem sandbox or approval prompts; local commands have direct network access; project trust is unchanged.",
      "reviewerAuthority": "none",
      "available": true
    }
  ]
}
```

- **Verified:** four profiles, all available. `:auto-review` is new relative to the mapping comment in `/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Muse/Provider.permissions.ts:3-16`.
- **Not verified:** approval-mode values (`promptUnmatched`, `allowAll`, …) have no list call in this probe.

## Pi

`/Users/youpele/DevWorld/bigbud/apps/server/node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-types.d.ts` (package 1.10.0; byte-identical to the installed CLI's copy under `~/.pi/agent/install/releases/1.10.0/`). Command types: `prompt`, `steer`, `follow_up`, `abort`, `new_session`, `get_state`, `set_model`, `cycle_model`, `get_available_models`, `set_thinking_level`, `cycle_thinking_level`, `get_available_thinking_levels`, `set_steering_mode`, `set_follow_up_mode`, `compact`, `set_auto_compaction`, `set_auto_retry`, `abort_retry`, `bash`, `abort_bash`, `clear_queue`, `get_session_stats`, `export_html`, `switch_session`, `fork`, `clone`, `get_fork_messages`, `get_entries`, `get_tree`, `get_last_assistant_text`, `set_session_name`, `get_messages`, `get_commands`, plus `extension_ui_request` / `extension_ui_response`. The only `mode` fields are steering/follow-up queue modes (`"all" | "one-at-a-time"`).

- **Verified (by type inspection):** Pi RPC 1.10.0 has no permission, approval or plan mode and no list call for one. No live call made.

## Summary

| Provider    | Native list method                                                              | Ids observed                                                                                                                              | Set method that works                                                                     | Change notification observed                                  |
| ----------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Cursor      | `session/new` → `modes.availableModes` + `configOptions[mode]`                  | `agent` (current), `plan`, `ask`                                                                                                          | `session/set_config_option("mode")` and `session/set_mode`                                | `current_mode_update` only                                    |
| Devin       | `session/new` → `modes.availableModes` + `configOptions[mode]`                  | `accept-edits` "Code" (current), `smart`, `ask`, `plan`, `bypass`                                                                         | `session/set_config_option("mode")` and `session/set_mode`                                | `config_option_update` + `current_mode_update`                |
| Antigravity | `session/new` → `modes.availableModes` + `configOptions[mode]`                  | `default` (current), `accept-edits`, `auto`, `plan`                                                                                       | `session/set_config_option("mode")` and `session/set_mode`                                | `current_mode_update` + `config_option_update`                |
| Codex       | `collaborationMode/list`, `permissionProfile/list` (0.164.0, 0.166.0, 0.177.4)  | modes `plan`, `default`; profiles `:read-only`, `:workspace`, `:danger-full-access`                                                       | per turn: `turn/start.collaborationMode`, `permissions` (schema only, not live)           | not tested (needs a turn)                                     |
| Copilot     | none (fixed `SessionMode`); `mode.get`                                          | `interactive` (current), `plan`, `autopilot`                                                                                              | `session.rpc.mode.set({mode})`                                                            | `session.mode_changed {previousMode, newMode}`                |
| Claude      | none (fixed `PermissionMode`); `initializationResult().current_permission_mode` | `default` (current), `acceptEdits`, `plan`, `auto`, `dontAsk`; `bypassPermissions` only if started with `allowDangerouslySkipPermissions` | `query.setPermissionMode(mode)` → `{mode}`                                                | `system/status` with `permissionMode`                         |
| OpenCode    | `agent.list` (empty on cold start; retry)                                       | primary visible: `build`, `plan` (+ user `babysitter`, `review-fixer`); hidden: `compaction`, `title`, `summary`                          | `session.create({agent})`, `session.switchAgent` (no id validation); not `session.prompt` | not observed (event `session.agent.selected` exists in types) |
| Muse        | `permissionProfile/list`                                                        | `:read-only`, `:ask-me`, `:auto-review`, `:unrestricted`                                                                                  | not tested (session start param `permissionProfile`)                                      | not tested                                                    |
| Pi          | none                                                                            | none                                                                                                                                      | none                                                                                      | none                                                          |
