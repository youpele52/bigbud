# Antigravity ACP Qualification (Phase 0a and 0b)

**Date:** 21 December 2026
**Plan:** [Antigravity provider plan](../plans/2026-12-18-antigravity-acp-provider-plan.md), Phase 0
**Script:** `apps/server/scripts/antigravityQualification/` (`just server-antigravity-qualify`, see [COMMANDS](../COMMANDS.md#antigravity-acp-qualification))
**Tested-up-to CLI version (D6):** 1.6.1

## Environment

| Item         | Value                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI          | `agy` 1.6.1 at `~/.local/bin/agy` (single 300 MB binary), `--version` exit 0                                                                                                                                         |
| Is the CLI   | Yes: `agy acp --help` exits 0 and lists 27 ACP flags (A11)                                                                                                                                                           |
| OS           | macOS 27.3 (Darwin 27.3.0)                                                                                                                                                                                           |
| Architecture | arm64 (Apple silicon)                                                                                                                                                                                                |
| Account      | Signed in with `agy login`; tier id `free-tier`. No email or name is sent over ACP. Other details redacted                                                                                                           |
| Profiles     | Throwaway, under `/tmp/agy-qual/profiles/*`, deleted afterwards                                                                                                                                                      |
| Spawn        | `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp`, `GEMINI_HOME=<profile>`, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, inherited `GEMINI_*`, `GOOGLE_*`, `CLOUDSDK_*`, `AGY_*`, `BROWSER` and `SSH_*` dropped |

**Billable prompts sent: 5** (budget was about 4). Prompts 1–4 come from one `--billable` run. Prompt 5 re-ran step 7 because prompt 1 showed that questions need form elicitation (see G6). Prompt 5 hung waiting for an `elicitation/create` reply the script did not yet send, and was cut at the 90 second bound. No further prompt was sent. Step 15 sent no prompt.

**User data:** `agy conversations list` printed identical output before and after every run (`Saved conversations: 2`). Nothing under `~/.gemini` was read or written.

**Side effect to note:** the signed-out `authenticate` without a fake `SSH_CONNECTION` (step 4) ran twice. The script cannot see whether agy opened a browser sign-in tab; if Google sign-in tabs appeared around 02:30 CET, they came from this step.

## Gate Summary

| Gate | Result                      | Short evidence                                                                                                                                                 |
| ---- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1   | Pass                        | `initialize`, `session/new`, `session/resume` and `session/request_permission` all decode with bigbud's `effect-acp` schema                                    |
| G2   | Pass                        | Every write landed in the test profile or the working directory the test created; the user's conversation list was unchanged                                   |
| G3   | Pass                        | D3(a): `authenticate {oauth-personal}` succeeded silently in 0.7–1.1 s with no file token storage                                                              |
| G4   | Partial                     | Signed out, plain: `authenticate` hangs to the 30 s bound. With fake `SSH_CONNECTION`: `-32603` in about 80 ms. `session/new` with no auth: `-32000`           |
| G5   | Pass                        | `model`, `thought_level`, `mode` as A6; `set_config_option("mode", "plan"/"default")` works; `session/set_mode` also works                                     |
| G6   | Partial                     | Permission options are `allow`/`allow_once` and `deny`/`reject_once`. Questions are **not** permission requests: they are `elicitation/create`                 |
| G7   | Partial                     | The client MCP server is started and listed at `session/new` (with or without the eager list); no tool call was observed                                       |
| G8   | Pass (different error code) | Resume in a new process restored context with no replay. An unknown id returns `-32603`, not `-32002`                                                          |
| G9   | Pass                        | A probe session leaves only `conversations/<id>.db` and `brain/<id>/`; after deletion nothing remains and `session/list` is empty                              |
| G10  | Partial                     | Cancel during a pending permission settled the prompt (`cancelled`) in 4 ms without a reply. Cancel while streaming was not measured                           |
| G11  | Pass (idle only)            | Two sessions with different working directories ran on one process and stayed separate; with `--process-per-session` a killed worker took only its own session |
| G12  | Partial                     | The `skills.json`-referenced skill loads. Project `.agents/skills` and `.agent/skills` load; project `.gemini/skills` does **not**                             |
| G13  | Not tested                  | No cheap non-quota failure exists: an unusable model is rejected by `set_config_option` (`-32602`) before any prompt                                           |

**D3 outcome: (a), shared keyring.** D3(b) was not needed and not tested.

## Gate Details

### G1: initialize decodes; binary is the CLI (A1, A11) — Pass

- `protocolVersion: 1`. `agentInfo: {name: "Antigravity ACP Server", version: "1.6.1"}` (upstream's fixture says `antigravity-acp`; do not match on the name).
- `agentCapabilities`: `loadSession: true`; `promptCapabilities {image, audio, embeddedContext}` all true; `sessionCapabilities {resume, close, load, list, additionalDirectories, fork}`; `mcpCapabilities.http: true`; `auth.logout`; `_meta.antigravity {tier, systemPrompt.append, autoReview, turnUsage}`. agy also sends snake_case duplicates (`load_session`, `session_capabilities`, `mcp_capabilities`), which the schema ignores.
- `authMethods`: `oauth-personal`, `gemini-api-key`, `agent-platform`.
- `Schema.decodeUnknownSync` with `packages/effect-acp/src/_generated/schema.gen.ts` succeeded for `InitializeRequest` (with `elicitation: {form: {}}`), `InitializeResponse`, `NewSessionResponse`, `ResumeSessionResponse` and `RequestPermissionRequest`.

### G2: state stays in the profile (A2) — Pass

Names written under a profile (contents not opened):

- `antigravity-acp/`: `settings.json` (written by the script), `installation_id`, `jetski_state.pbtxt`, `conversation_summaries.db`, `conversations/<id>.db`, `brain/<id>/{scratch,.user_uploaded}/`, `implicit/*.pb`, `cache/{onboarding.json, acp-auth-state.json}`, `log/acp-server-<time>-<pid>.log`, `builtin/{skills,plugins,contrib}`, `crashes/`, `daemon/`, `media_cas/cas/`.
- `config/`: `config.json`, `mcp_config.json`, `.migrated`, `projects/` (and the test's `skills.json`).

`lsof` on a running `agy acp` showed no open files outside the profile other than the binary and system files. A working directory with no skill folders stayed empty (agy 1.6.1 no longer creates empty `.gemini/skills` or `.agents/skills`). Limit: `~/.gemini` itself was not inspected, by rule; only `agy conversations list` was compared.

### G3: sign-in (A3, A4, A5) — Pass, D3(a)

- With no `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, `authenticate {methodId: "oauth-personal"}` returned `{_meta: {antigravity: {tier: {id: "free-tier", …}}}}` in 685–1,102 ms. No browser and no prompt.
- **A5 refuted in part:** when signed in, `session/new` **without** `authenticate` also succeeds. `authenticate` is not required first, but it is the only call that proves sign-in without creating a session.

### G4: signed-out behaviour (A5) — Partial; prescribed fallback applies

Fresh profile with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`:

| Request                              | Without `SSH_CONNECTION`                          | With `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0`                                                                                                     |
| ------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authenticate {oauth-personal}`      | No reply before the 30 s bound; process alive     | `-32603` in 73–84 ms: "No browser is available here (this is a remote (SSH) session, …). Run \`agy acp --login\` in a terminal on this machine …" |
| `session/new` without `authenticate` | `-32000` "Authentication required" in about 60 ms | `-32000` "Authentication required" in about 50 ms                                                                                                 |

Whether a browser opened in the plain case could not be observed. **Fallback (plan G4):** fail `authenticate` after a timeout and kill the process; set the fake `SSH_CONNECTION`, which turns the hang into an immediate, distinguishable `-32603`. Never run discovery automatically while signed out.

**Auth error codes for Phase 3:** `-32000` "Authentication required" (any session call while signed out) and `-32603` whose message starts "No browser is available here" (`authenticate` under the fake `SSH_CONNECTION`).

### G5: config options and modes (A6) — Pass

`session/new` returns both the ACP `modes` block and `configOptions`, plus the unstable `models` block.

| Config id       | Category        | Type   | Values (current first)                                                                          |
| --------------- | --------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `model`         | `model`         | select | `gemini-helium` "Gemini Helium" (current), `gemini-4-hydrogen` "Gemini Hydrogen"                |
| `thought_level` | `thought_level` | select | `low` "Low", `medium` "Medium", `high` "High" (current), `xhigh` "Extra" — same for both models |
| `mode`          | `mode`          | select | `default` (current), `accept-edits`, `auto`, `plan`                                             |

- Mode ids (`modes.availableModes[].id`): `default`, `accept-edits`, `auto`, `plan`; `currentModeId: "default"`.
- `models.availableModels[].modelId` uses level-suffixed ids (`gemini-helium-high`, `…-xhigh`, `…-medium`, `…-low`, and the same for `gemini-4-hydrogen`); `currentModelId: "gemini-helium-high"`. bigbud should use the config option, not this block.
- `session/set_config_option {sessionId, configId: "mode", value: "plan"}` then `"default"`: both succeed and return the full `configOptions`. Each also emits `current_mode_update` and `config_option_update` notifications.
- `session/set_mode {sessionId, modeId}`: also succeeds (returns `{}`). No new runtime path is needed.
- `accept-edits` and `auto` are accepted by `set_config_option` on 1.6.1 (upstream's comment that agy rejects them is out of date); `yolo` returns `-32602` "Unknown mode: yolo". bigbud still never selects them (D4).
- `set_config_option("model", <value>)` returns that model's `thought_level` options in the response.
- Errors: unknown model `-32602` "Unknown model ID: not-a-model" (also from `session/set_model`); bad level `-32602` 'Thinking level "not-a-level" is not offered for model "Gemini Hydrogen"'.

### G6: permission options and questions (A7) — Partial; prescribed fallback applies

Permission request (`run_command`, step 9), agent request id is a **string** (`"1"`):

```json
{
  "sessionId": "<id>",
  "toolCall": {
    "sessionUpdate": "tool_call",
    "toolCallId": "call_15099251179849518756",
    "name": "run_command",
    "kind": "execute",
    "status": "pending",
    "title": "sleep 20",
    "args": {
      "CommandLine": "sleep 20",
      "NotificationTimeoutSeconds": 30,
      "WaitMsBeforeAsync": 5000,
      "toolSummary": "Run sleep 20"
    },
    "rawInput": {
      "CommandLine": "sleep 20",
      "NotificationTimeoutSeconds": 30,
      "WaitMsBeforeAsync": 5000,
      "toolSummary": "Run sleep 20"
    }
  },
  "options": [
    { "optionId": "allow", "name": "Allow", "kind": "allow_once" },
    { "optionId": "deny", "name": "Deny", "kind": "reject_once" }
  ]
}
```

No `allow_always`. The reply is `{outcome: {outcome: "selected", optionId: "allow" | "deny"}}`.

**Questions (refutes A7's `interaction_` shape on 1.6.1):**

1. agy emits `tool_call` `{title: "Run ask_question", kind: "other", status: "in_progress", toolCallId: "call_<digits>"}`, then a `tool_call_update` with `name: "ask_question"` and `rawInput: {questions: [{question: "Proceed?", options: ["Yes", "No"], is_multi_select: false}]}`.
2. **Client without form elicitation** (prompt 1): agy cancels `ask_question`, prints the question as agent text (`"Proceed?\n- [1] (Recommended) yes\n- [2] no"`) and ends the turn with `end_turn`.
3. **Client advertising `clientCapabilities.elicitation: {form: {}}`** (prompt 5): agy sends an agent-to-client **request with method `elicitation/create`** and waits for the reply. The payload was not captured (the script only handled `session/elicitation`; fixed since, unverified live). Upstream documents the form (`AntigravityProtocol.ts:296-447`): `mode: "form"`, one property per question `qN` (single choice whose values are 1-based string indices `"1"`, `"2"`, …, title is the question), an "Other" text field `qN_other`, and the reply `{action: "accept", content: {qN: "<index>"}}` or `{action: "cancel"}`.

bigbud's `effect-acp` routes `session/elicitation` only (`_generated/meta.gen.ts:24`). `elicitation/create` falls through to the client's ext-request handler (`protocol.routing.ts:213-217`, `client.ts:131-140`), so bigbud can handle it without patching `effect-acp`.

**Fallback (plan G6):** port upstream's `ask_question` elicitation-form handling (`AntigravityProtocol.ts:202-447`), registered for `elicitation/create`. Capture one real payload on the next qualification run (`--billable --only billablePrompt`).

### G7: eager MCP (A8) — Partial

- With the stdio test server in `mcpServers` (name `bigbud_qual`) and `_meta: {antigravity: {eagerMcpServers: ["bigbud_qual"]}}`, `session/new` succeeded. agy sent the server `server/discover` (a non-MCP method; the `-32601` reply was tolerated), then `initialize`, `notifications/initialized`, `tools/list`, and later `notifications/roots/list_changed`.
- **Without** the eager list, agy did exactly the same at `session/new`. So the connection is always eager on 1.6.1; what the eager list changes (direct tool vs `call_mcp_tool`) needs a model turn to see.
- `session/resume` in a new process reconnects the MCP servers passed with it.
- No MCP tool call happened in either prompt, so tool naming (`mcp_<server>_<tool>` or `call_mcp_tool`) and its approval were not observed.

Name format accepted: an `mcpServers[].name` string with underscores, echoed verbatim in `eagerMcpServers`. **Plan fallback** (only if a call fails): rely on lazy `call_mcp_tool` and document the extra approval. The next billable re-run (one prompt) settles this.

### G8: resume (A9) — Pass, with a different error code

- New process, `session/resume {sessionId, cwd, mcpServers, _meta}`: success in 44–56 ms. The response carries the full `models`, `modes` and `configOptions`.
- Only `available_commands_update` and `session_info_update` followed; **no history replay**.
- Follow-up prompt answered from the earlier turn ("no file was created and `qual_echo` was never called because `ask_question` was canceled"), with 9,644 cached-read tokens: context restored.
- **Unknown id:** `-32603` "Failed to read session <id>; retry, or load it with session/load". The same error for a session whose files were deleted. Not `-32002`.
- `-32002` "Session not found: <id>" appears for a request to a session that this process no longer serves (a killed `--process-per-session` worker).
- **Kill during a running prompt** (SIGKILL while streaming), new process, resume: resume succeeded, and agy did **not** continue the interrupted turn by itself within 15 s. No permission request arrived.
- Whether model and level survive resume (#1460) was not tested: the session never changed them.

### G9: probe session deletion (A10) — Pass

A never-prompted probe session wrote only `conversations/<id>.db` and `brain/<id>/` (`scratch/`, `.user_uploaded/`). No `.db-wal`, `.db-shm`, `.db-journal`, `.meta` or `annotations/<id>.pbtxt`. After deleting the port map's list (process stopped first), no path containing the id remained, a new process's `session/list` was empty, and resuming the id returned `-32603`. `conversation_summaries.db` and `implicit/*.pb` were not opened, so a leftover row there cannot be ruled out.

Upstream proves workspace ownership from `<id>.meta`, else from the SQLite db. **1.6.1 writes no `.meta` for an unprompted session**, so that proof would need the SQLite read. bigbud's probe can rely on its own unique temporary working directory and the session id it created instead.

### G10: cancel — Partial

| Case                                                                    | Result                                                                                                                                                   |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session/cancel` while a `run_command` permission is pending            | Prompt returned `stopReason: "cancelled"` 4 ms after the notification, without the client answering the pending request; two `tool_call_update` followed |
| `session/cancel` while streaming                                        | Not measured (no auto-continuation to cancel, no prompt left in budget)                                                                                  |
| Updates or permission requests after a prompt ends (background command) | Not exercised                                                                                                                                            |

**Fallback (plan G10)** for the unmeasured case: after the bound, stop the process. Keep the bound at 10 s.

### G11: process model (A12) — Pass at idle

| Mode                    | Sessions                        | Processes      | Idle RSS | Cancel on B  | Kill one worker                                                                          |
| ----------------------- | ------------------------------- | -------------- | -------- | ------------ | ---------------------------------------------------------------------------------------- |
| Shared (default)        | 2, different cwds, distinct ids | 1              | 210 MB   | C unaffected | n/a                                                                                      |
| `--process-per-session` | 2                               | 1 + 3 children | 536 MB   | C unaffected | That session then returns `-32002`; the other session and the front process keep working |

Updates carried the right `sessionId`. Not tested: two concurrent prompts, or permission routing under load. Per the plan, a pass goes to the user before Phase 3 (Open Questions).

### G12: skills (A13) — Partial

| Root                                                                                    | Listed in `available_commands_update`                                       |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `<profile>/config/skills.json` → `{"entries":[{"path":"/tmp/agy-qual/global-skills"}]}` | Yes (`qual-global-skill`)                                                   |
| Project `.agents/skills/<name>/SKILL.md`                                                | Yes                                                                         |
| Project `.agent/skills/<name>/SKILL.md`                                                 | Yes                                                                         |
| Project `.gemini/skills/<name>/SKILL.md`                                                | **No**, also with a git repo and with the profile directory named `.gemini` |

- **Accepted `skills.json` shape:** `{"entries": [{"path": "<absolute skill root>"}]}`, where the root holds `<skill-name>/SKILL.md` with `name` and `description` front matter. Upstream also writes `"inherits": [{"path": "<other skills.json>"}]`; not tested.
- Skills appear as `availableCommands` entries `{name, description}` next to agy's built-ins (`goal`, `compact`, `schedule`, `browser`, `plan`, `grill-me`, `learn`, `agy-customizations`, `antigravity-guide`, `run-workflow`, `swarm`, `usage`).
- agy did not create empty skill folders in the working directory.
- Whether agy loads project `.gemini/skills` in the user's own profile was not testable without touching `~/.gemini`.

**Consequence for D7:** list `.agents/skills` and `.agent/skills` as project roots, and not `.gemini/skills` (bigbud must not list skills the agent cannot load). Global skills work through `skills.json`.

### G13: API failure shape (A14) — Not tested

No cheap non-quota failure was found: an unknown or unavailable model is refused by `set_config_option` / `session/set_model` with `-32602` before any prompt, so a turn never starts. No quota was spent trying. **Fallback (plan G13):** a named v1 exception the user signs off before Phase 3, or port upstream's log reader.

## Measurements (step 13)

| Launch                 | Spawn → `initialize` | Spawn → `session/new` (incl. `authenticate`) | Idle RSS | Profile size after |
| ---------------------- | -------------------- | -------------------------------------------- | -------- | ------------------ |
| First (new profile)    | 81 ms                | 980 ms                                       | 200 MB   | 1.6 MB             |
| Repeat (same profile)  | 89 ms                | 911 ms                                       | 199 MB   | 2.0 MB             |
| First (second profile) | 90 ms                | 986 ms                                       | 200 MB   | 1.6 MB             |

- `authenticate` is most of the time (685–1,102 ms); `session/new` itself takes 10–48 ms; `session/resume` 44–56 ms.
- **The "about 1 GB unpacked per launch" claim is refuted on 1.6.1 macOS:** the binary is a single 300 MB file; each profile gets a 1 MB `builtin/` folder (skills and plugins), repeated per profile; `lsof` shows nothing unpacked elsewhere.
- **Decision input:** a relaunch costs about 1 s and 200 MB. An idle-process stop is not needed in v1, and the live access-mode switch saves about 1 s per toggle, not a large unpack.

## Prompt evidence (steps 7–9)

| Prompt | Purpose                                  | Stop reason | Notes                                                                      |
| ------ | ---------------------------------------- | ----------- | -------------------------------------------------------------------------- |
| 1      | Question, MCP call, file write           | `end_turn`  | No elicitation capability: question printed as text; no tool call or write |
| 2      | Follow-up after resume in a new process  | `end_turn`  | Remembered the first turn                                                  |
| 3      | `sleep 20` command, cancel while pending | `cancelled` | Permission shape above                                                     |
| 4      | Streaming answer, SIGKILL mid-stream     | —           | No auto-continuation after resume                                          |
| 5      | Step 7 again with form elicitation       | bound hit   | `elicitation/create` arrived and was not answered                          |

`update_steps` was not seen. `session/update` kinds seen: `available_commands_update`, `usage_update` (`{used, size}`, size 1,048,576), `session_info_update`, `agent_thought_chunk`, `agent_message_chunk`, `tool_call`, `tool_call_update`, `current_mode_update`, `config_option_update`. Prompt responses carry `usage {inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens}`.

## Still open for the next qualification run

One billable prompt (`just server-antigravity-qualify --billable --only billablePrompt`) would record the `elicitation/create` payload, the MCP tool name and its approval, and the file-write permission. Cancel while streaming, background updates after a prompt ends, and G13 remain unmeasured.

## Follow-up billable prompt (21 December 2026, user-approved)

`just server-antigravity-qualify --billable --only billablePrompt`, one prompt, `end_turn` after 15.1s. This closes the open parts of G6 and G7.

- **Question (G6 pass).** With form elicitation advertised, agy sends `elicitation/create` with `mode: "form"`, `message: "The agent has a question."`, the `toolCallId` of the `ask_question` tool call, and a `requestedSchema` whose properties are `q1` (`type: "string"`, `title` = the question, `oneOf: [{const: "1", title: "yes"}, {const: "2", title: "no"}]`) plus an optional free-text `q1_other`. The answer `{action: "accept", content: {q1: "<1-based index>"}}` was accepted and the turn continued.
- **MCP tool (G7 pass).** The client server `bigbud_qual` with tool `qual_echo` was called as `mcp_bigbud_qual_qual_echo` (`mcp_<server>_<tool>`), with `toolSummary` added to the arguments. It raised a permission request (`kind: "other"`, options `allow`/`allow_once` and `deny`/`reject_once`) and completed with `rawOutput: "echo: hi"`.
- **File write.** `write_file` arrives with `kind: "edit"`, `locations[].path`, `rawInput {Path, Content, Overwrite}` and a `diff` content block, followed by the same two permission options.
- Update kinds seen: `available_commands_update`, `usage_update`, `session_info_update`, `tool_call`, `tool_call_update`, `agent_message_chunk`. `usage_update` carries token usage, which was not expected from the research.

## User decisions (21 December 2026)

- **G11:** one `agy acp` process per session in v1, as planned. Shared process deferred.
- **G13:** accepted as a named v1 limitation: some non-quota API failures appear as a normal finished turn. The log reader is deferred.
- **G6/G7:** the extra billable prompt above was approved and run.
