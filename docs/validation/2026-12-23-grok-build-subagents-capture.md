# Grok Build subagents: ACP capture (23 December 2026)

Evidence for Phase 7 of [the provider subagents plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-23-provider-subagents-plan.md).

## Setup

- Binary: Grok Build `grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]` (`agent-host-2.0.25-macos-aarch64`), the same build the user installed in `~/.grok`.
- Run in the isolated test home `/tmp/grok-dl/home` (Free account), launched as `--no-auto-update agent stdio`, never the user's own `~/.grok`.
- Client `initialize` sent `clientCapabilities.subagents: {}`. Grok's `initialize` reply advertises no subagent capability either way; its `_meta["x.ai/hooks"].blockingEvents` lists `subagent_stop`.
- Three short paid prompts on `grok-4.7` (approved by the user), plus free extension-method probes.
- Raw JSON-RPC logs and probe scripts: `/Users/youpele/DevWorld/bigbud-evidence/grok-subagents-2026-12-23/` (`cap1.jsonl` foreground, `cap2.jsonl` background, `cap3.jsonl` background + cancel).

## Verified facts

1. **Spawning.** The model calls the `spawn_subagent` tool (`_meta["x.ai/tool"].kind: "task"`). Grok first sends a standard `session/request_permission` on the parent with options `allow-once` ("Yes, run this subagent") and `reject-once`, and `_meta.subagentDescription` / `_meta.subagentInput`.
2. **Lifecycle frames** arrive as the JSON-RPC notification `_x.ai/session_notification` (not `session/update`), with `params: {sessionId: <parent>, update: {...}, _meta?}`:
   - `subagent_spawned`: `subagent_id`, `parent_session_id`, `parent_prompt_id`, `child_session_id` (equal to `subagent_id` in every capture), `subagent_type`, `description`, `effective_context_source`, `model`, `agentAddress`; `_meta["x.ai/subagentModelName"]` is a display name.
   - `subagent_finished`: `subagent_id`, `child_session_id`, `status` (`completed`, `cancelled`), optional `error` (`"Subagent was cancelled"`), `tool_calls`, `turns`, `duration_ms`, `tokens_used` (0 in every capture), `output` (absent when cancelled), `will_wake`.
   - The same notification also carries `turn_completed` (`prompt_id`, `stop_reason`, `usage`), `response_completed`, `interaction_resolved`, `session_summary_generated` and `last_turn_summary`.
   - ACP v1.20 `subagent_update` was never sent.
3. **Child activity** uses standard `session/update` with `sessionId` set to the child session: `user_message_chunk` (the subagent's prompt, `_meta.taskCallId` = the parent's spawn tool call), `agent_message_chunk`, `tool_call`, `tool_call_update`.
4. **Foreground subagent:** the parent's spawn tool call completes when the child finishes, with the result text in `content` and `rawOutput.type: "SubagentCompleted"`. Then the parent continues the same prompt.
5. **Background subagent** (`run_in_background: true`): the spawn tool call completes at once ("Subagent started in background"), and the parent's prompt returns (`stopReason: end_turn`). When the child ends, Grok wakes the parent **on its own**, with no client request:
   - a parent `user_message_chunk` holding a `<system_notification>` task report (`status: success` or `aborted`);
   - `subagent_finished`;
   - parent `agent_message_chunk`s;
   - `_x.ai/session_notification` `turn_completed` with `prompt_id` `subagent-completed-<subagentId>#<uuid>`.
     There is no turn-start frame for the woken reply.
6. **Cancel:** `_x.ai/subagent/cancel {sessionId: <parent>, subagentId}` returns `{subagentId, cancelled: true, outcome: {kind: "cancelled"}}` and Grok sends `subagent_finished` with `status: "cancelled"`. An unknown ID returns `cancelled: false, outcome.kind: "not_found"`. Missing `subagentId` is a `-32602` error. No `sleep` process was left running.
7. **Listing:** `_x.ai/subagent/list_running {sessionId}` returns `{subagents: [{subagentId, parentSessionId, childSessionId, subagentType, description, startedAtEpochMs, durationMs, turnCount, toolCallCount, tokensUsed, contextWindowTokens, contextUsagePct, toolsUsed, errorCount}]}`.
8. Other subagent methods exist in the binary but were not exercised: `_x.ai/subagent/get` (needs `subagentId`), `_x.ai/subagent/message`, `_x.ai/subagent/view`, `_x.ai/task/kill` (needs `sessionId`).

## Not verified

- Whether Grok sends these frames when the client does **not** set `clientCapabilities.subagents`.
- A failed (not cancelled) subagent's `status` value, nested subagents, child permission requests, and behaviour after `session/load` of a parent with a running child.
- The legacy Cursor CLI's `subagent_spawned` / `subagent_state_update` frames (`_meta.cursor`); that CLI is no longer installed here.
