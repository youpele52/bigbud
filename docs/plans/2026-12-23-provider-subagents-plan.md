# Provider subagents and chatting while they run

> **Status: In progress** (23 December 2026). Based on `dev` at `2dd59f4e87f`. Revalidate the cited lines if `dev` moves past it before a phase starts. Cursor moved to its own plan.

**Date:** 23 December, 2026
**Status:** In progress
**Owner:** Provider maintainers

## Summary

Every provider whose agent can start subagents should show them in the Subagents card, and let the user keep chatting with the parent while they run. When a subagent finishes and the parent replies on its own, that reply appears once, as its own turn. Subagent approvals and questions appear in the parent thread, and Stop ends the subagents too.

Today this works for Claude and CLIProxy only. Pi, Oh My Pi and Codex work partly. OpenCode V2, Devin, Antigravity and Muse have subagents that bigbud does not show. Cursor is out of scope here; see Decisions.

## Related Work

- Bigbud note and Kanban card: None identified. The request came from chat.
- [Subagent display plan](2026-10-16-claude-agent-sdk-and-subagent-display-plan.md). This plan replaces its OpenCode V2 gate G4 for local Full access only.
- [OpenCode V2 subagent evidence](../validation/opencode-v2-subagent-evidence-2026-10-16.md), [Antigravity ACP qualification](../validation/antigravity-acp-qualification-2026-12-21.md), [Muse provider plan](2026-10-13-meta-muse-code-provider-plan.md)
- ACP subagents: [protocol page](https://agentclientprotocol.com/protocol/v1/subagents), [RFD](https://agentclientprotocol.com/rfds/subagents), stabilised in ACP v1.20.0 on 20 November 2026
- OpenCode docs: [tools](https://opencode.ai/docs/tools/), [agents](https://opencode.ai/docs/agents/), [permissions](https://opencode.ai/docs/permissions/)
- Vendor docs: [Devin subagents](https://docs.devin.ai/cli/subagents), [Antigravity subagents](https://antigravity.google/docs/subagents/?tab=cli), [Antigravity CLI changelog](https://raw.githubusercontent.com/google-antigravity/antigravity-cli/main/CHANGELOG.md)

## Decisions

- **23 December 2026:** support subagents for every provider that has them, and let the user chat with the parent while they run.
- **23 December 2026, Cursor:** left out of this plan. Cursor has been renamed Grok Build, and a separate thread plans that upgrade. Cursor subagents follow it; until then Cursor stays `none` and its ACP initialisation is unchanged.
- **23 December 2026, Grok Build:** the upgrade landed (`60f38d9ad9a`), and the user asked to hook up Grok's subagents. Three approved paid captures on an isolated Free test account confirmed Grok's own `_x.ai` subagent frames; see Phase 7. The legacy Cursor CLI stays unchanged.
- **23 December 2026, Antigravity:** if it only reports subagent activity mixed into the parent session, bigbud shows what it reports (approvals, questions, replies) without separate subagent entries. The user accepted this limitation.
- **23 December 2026, defaults chosen to avoid blocking implementation:**
  - A provider becomes `native` only when its own typed SDK or real recorded sessions prove the data: OpenCode V2 (recorded sessions) and Muse (SDK 1.4.14 typings). Devin and Antigravity get the full ACP mapping, but stay `gated` until a live capture confirms what they send. Their evidence text says so.
  - Where a step depends on a live capture that has not run, the default is no behaviour change, and the step is recorded as pending.
  - A reply the parent starts on its own notifies exactly as Claude's do today: it is an ordinary turn, so the usual completion notification applies.
- **23 December 2026, OpenCode V2:** in Full access, a subagent follows its own OpenCode permissions. bigbud's protected folders, such as OpenCode's data and config, may therefore not be blocked for it. Other access modes keep subagents denied.

## Problem

Findings from code and installed CLIs, 23 December 2026. Paths are under `apps/server/src/` unless they start with `apps/web` or `packages`.

| Provider         | Has subagents                               | bigbud shows them                                                      | Chat while they run                                                               | Parent's unprompted reply                                                                                                                                                   |
| ---------------- | ------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude, CLIProxy | Yes                                         | Yes                                                                    | Yes                                                                               | New turn (`provider/Layers/Claude/Adapter.stream.handlers.messages.ts:231-269`)                                                                                             |
| Pi               | Yes, including background                   | Yes                                                                    | Yes                                                                               | No turn ID; appended to the last turn (`provider/Layers/Pi/Adapter.stream.stdout.ts:83-139`, `emitWithTurnAppend` in `provider/Layers/Pi/Adapter.stream.handlers.ts:22-38`) |
| Oh My Pi         | Yes, including detached                     | Yes                                                                    | No: busy until `session_settled` (`provider/Layers/OhMyPi/Adapter.turn.ts:45-51`) | Dropped (`provider/Layers/OhMyPi/Adapter.lifecycle.ts:138`)                                                                                                                 |
| Codex            | Yes                                         | Yes                                                                    | Yes                                                                               | Not handled; unclear whether Codex does this                                                                                                                                |
| Copilot          | Yes, inside a turn                          | Yes                                                                    | Not needed                                                                        | Not needed                                                                                                                                                                  |
| OpenCode V2      | Yes, always background                      | No: denied by `provider/Layers/OpencodeV2/Runtime.policy.shared.ts:29` | —                                                                                 | —                                                                                                                                                                           |
| Devin            | Yes, foreground and background              | No                                                                     | —                                                                                 | —                                                                                                                                                                           |
| Antigravity      | Yes: browser subagent, `/swarm`, background | No                                                                     | —                                                                                 | —                                                                                                                                                                           |
| Muse             | Yes                                         | No: gated by choice                                                    | —                                                                                 | —                                                                                                                                                                           |

Shared behaviour:

- The web composer shows **Queue** instead of Send while background subagents run (`apps/web/src/components/chat/composer/ComposerPrimaryActions.tsx:150-180`, `apps/web/src/components/chat/view/chat-view/chat-view-prompt-queue.hooks.ts:73-77`). The queue releases once the root turn is idle, so this works but looks wrong.
- The server queue checks only the root turn (`orchestration/QueuedPromptPolicy.logic.ts:255-261`), and background subagents may outlive their turn (`orchestration/Layers/ProviderRuntimeIngestion.staleTasks.ts:7`).
- No test covers chatting while subagents run, or a reply the parent starts on its own.

### Provider evidence

**OpenCode V2 (2.6.6).** Read-only check of the local OpenCode database: 130 bigbud root sessions, none with a child. Sessions outside bigbud ran six subagents on 20 December:

- The tool part is `subagent`, with input `agent`, `description`, `prompt` and an optional `sessionID` to continue an earlier child. It completes at once with `metadata: { sessionID, status: "running" }`.
- The report is a `synthetic` message with `metadata: { source: "subagent", childID, agent, state: "completed" }`. It can arrive while the parent is busy or after its `idle` marker; in the second case the parent replies on its own.
- The user sent a message (seq 369) while a subagent ran; its report arrived afterwards (seq 382).
- Only `completed` was seen.

Other gaps, in `provider/Layers/OpencodeV2/`:

- `Runtime.background.projection.ts` rejects subagent reports.
- `Runtime.background.ts` accepts only OpenCode 2.0.32.
- `Runtime.family.interactions.ts` and `Runtime.family.stop.ts` only handle children enrolled through the unused 2.0.26 patch.
- `Runtime.reconnect.ts:213-215` blocks any thread that allows `subagent` without that patch.

**ACP standard.** ACP v1.20.0 defines subagents as child sessions:

- The client opts in with `clientCapabilities.subagents: {}`.
- The agent sends `sessionUpdate: "subagent_update"` on the parent, carrying the child's `sessionId`, `title`, `description`, `state` (`running`, `idle`, `requires_action`) and `capabilities.cancel`.
- The child's own updates arrive as normal `session/update`s under its own session ID. Nesting uses the same rule.
- Cancel uses `session/cancel` on the child.

bigbud's generated ACP schema is v0.11.3 (`packages/effect-acp/src/_generated/meta.gen.ts:2`) and has no subagent types. The ACP runtime assumes one session per connection.

**Cursor:** out of scope (see Decisions). For the follow-up: the installed cursor-agent 2026.11.22 bundle sends `subagent_spawned` and `subagent_state_update` frames with `_meta.cursor` when `clientCapabilities.subagents` is set.

**Devin (3000.18.2).** Has `run_subagent` and `read_subagent`, foreground and background. Its ACP update kinds include no subagent kind. The binary contains `_meta` keys such as `cognition.ai/subagent_started`, `cognition.ai/childSessionId` and `cognition.ai/parentEventId`, but none is documented.

**Antigravity (agy 1.6.1).** Its changelog says subagent replies, tool calls, permission requests and questions reach the editor (1.5.10, 1.5.15), apparently merged into the parent session. No child-session link is documented. The October qualification saw no subagent data.

**Muse (SDK 1.4.14).** The SDK has subagent items, `subagentOrigin` on approvals, and `subagent/stop`, `interrupt`, `resume`, `sendMessage`, `readResult` and `close`. bigbud gated them in its first Muse release.

## Goals

- Every provider with subagents shows them live in the Subagents card, with the fields it reports.
- The user can send to the parent while subagents run. The composer shows Send, not Queue, when only subagents are running.
- A reply the parent starts on its own appears once, as its own turn, including after a restart.
- Subagent approvals and questions can be answered from the parent thread, where the provider supports them.
- Stop ends the parent and its subagents, or says plainly that it could not confirm this.

## Non-Goals

- Subagents for OpenCode V2 outside local Full access, or in remote workspaces.
- Applying bigbud's own permission rules to provider subagents.
- A Stop button per subagent, where the provider has none today.
- Opening a subagent's full transcript.
- Changing bigbud's own delegated threads (`create_thread`).

## Current State

- **Shared event:** adapters emit subagents with `providerSubagentEvent` (`provider/providerSubagents.ts`). Each provider declares `native`, `gated` or `none` in `provider/providerSubagents.capabilities.ts`, and `provider/providerSubagents.conformance.test.ts` enforces it.
- **Parent replies after a background task:** only Claude handles these. It opens a synthetic turn when parent output arrives with no turn (`provider/Layers/Claude/Adapter.stream.handlers.messages.ts:231-269`). A new send closes it first (`provider/Layers/Claude/Adapter.sendTurn.ts:149-175`).
- **Stop:** thread Stop stops background children through `orchestration/Layers/ProviderCommandReactorHandlers.subagentSweep.ts` and adapter `stopSubagent`.
- **ACP:** Cursor, Devin and Antigravity share `provider/acp/`; this plan changes Devin and Antigravity only. Each vendor sets capabilities in its own `provider/acp/*AcpSupport.ts`.

## Phases

Each phase lists the providers it covers. Provider work can run in parallel once Phase 1 lands.

### Phase 0: Capture real behaviour

Goal: replace unknowns with recorded, redacted fixtures. No production change.

Use free evidence first: the recorded OpenCode sessions in the local OpenCode database (read-only), installed CLI bundles and SDK type definitions, and vendor docs. Turn each into redacted fixtures.

**Live captures use model credit, so ask the user before each one.** Implementation does not wait for them: where a shape is not yet recorded, code handles it defensively (unknown data keeps today's behaviour) and the plan records it as unverified. Live captures then confirm or correct the fixtures. Use a throwaway project and a cheap model. For each provider, record one subagent, two in parallel, a background one, a failed one, chatting while one runs, an approval, a question, and Stop mid-run.

- **OpenCode V2:** failed and cancelled report values, which session owns a child's approvals and questions, and whether interrupting the parent stops children.
- **Devin, Antigravity:** initialise ACP with `clientCapabilities.subagents: {}`. Record whether each sends `subagent_update`, vendor `_meta` keys or nothing. Record which session ID child updates use.
- **Oh My Pi:** whether it accepts a prompt while detached workers run.
- **Codex:** whether the parent ever replies on its own after a background child finishes.
- **Muse:** subagent items, approvals with `subagentOrigin`, and `subagent/stop`.

Exit: fixtures and a validation note per provider. Where a provider exposes no subagent data, record it and keep it `none` or `gated`.

### Phase 1: Shared foundations

Goal: shared building blocks, so no provider reinvents them.

1. **Replies started without a user message.** Add `apps/server/src/provider/providerInitiatedTurns.ts`, a small module with no provider state of its own:
   - `makeProviderInitiatedTurnStart({ provider, threadId, turnId, createdAt, providerRefs })` returns the `turn.started` event, with `raw.method` set to `<provider>/synthetic-turn-start`, as Claude does today.
   - Each adapter keeps its own turn state and marks a provider-initiated turn with `synthetic: true`. A new send closes it as `completed` before starting the user's turn, as in `Claude/Adapter.sendTurn.ts:149-175`.
   - Claude switches to the event builder only. Its existing tests stay unchanged.
   - **Restart** means a bigbud server or provider process restart. Nothing new is persisted. Pi, Oh My Pi and Claude lose their provider process on restart, so no turn survives to rebuild. The existing stale-turn recovery in orchestration covers it. OpenCode V2 rebuilds from native message history during reconcile (Phase 3).
2. **Composer.** Show Send rather than Queue when `session.activeTurnId` is null and `describeThreadBackgroundWork(thread).hasBackgroundWork` is true. This covers both background subagents and `hasOwnedV2DescendantWork` (`apps/web/src/logic/thread/threadBackgroundWork.logic.ts:49`). Keep Stop next to it. Keep Queue while the root turn runs.
   - `chat-view-prompt-queue.hooks.ts` has uncommitted changes from another thread. Keep them intact and change only the lines needed.
3. **ACP subagent schema and decoding.** `packages/effect-acp` has no generator: `scripts/generate.ts` was removed in `b71f7f94584`, and regenerating would change a 10,375-line file. Instead:
   - Hand-write the ACP v1.20 subagent additions in `packages/effect-acp/src/subagents.ts`: the `subagent_update` update (child `sessionId`, `title`, `description`, `state`, `capabilities.cancel`) and the `subagents` client capability. Follow the [ACP subagents page](https://agentclientprotocol.com/protocol/v1/subagents). Add a `./subagents` entry to `package.json` exports; `schema.ts` does not re-export it.
   - **Decoding today closes the connection on unknown updates.** `protocol.routing.ts:16,167-182` decodes `session/update` against the generated union and turns failure into `AcpProtocolParseError`, which ends the stream (`protocol.ts:148`) and the connection (`protocol.ts:194-202`). Change `handleRequestEncoded`:
     - A payload whose `update.sessionUpdate` is `subagent_update` decodes with the new schema and is dispatched as a new `AcpIncomingNotification` variant, `SubagentUpdate`.
     - Any other update kind the generated schema rejects is logged and dropped, not fatal. A malformed known kind keeps today's error.
   - Add `handleSubagentUpdate` to the client handlers next to `handleSessionUpdate`.
   - Tests: a `subagent_update` decodes and dispatches; an unknown kind does not close the connection; existing update kinds decode as before.

Exit: Claude tests pass unchanged. New tests cover the event builder, the composer button and the ACP subagent schema.

### Phase 2: Fix providers that already show subagents

Depends on Phase 1.

- **Pi:** when parent output arrives with no active turn, open a provider-initiated turn instead of appending to the last one through `emitWithTurnAppend`. Close it on `agent_end` or settle, or before the next send.
- **Oh My Pi:** default with no live capture: no change. If a capture shows it accepts prompts while detached workers run, end the turn when the parent finishes, not at `session_settled`, and show later parent output as a provider-initiated turn.
- **Codex:** default with no live capture: no change.

Exit: Pi tests for chatting during a run and a later reply the parent starts on its own.

### Phase 3: OpenCode V2 in Full access

Depends on Phases 0 and 1. Paths are in `provider/Layers/OpencodeV2/`.

1. **Turns.** In `Runtime.background.projection.ts`, end a user turn at its own `idle` marker. Track pending children per thread: a completed `subagent` call adds `metadata.sessionID`, and a matching report removes it. A report that wakes the parent goes through the shared helper. Reports from unknown children and unrecognised messages still fail closed.
2. **Closing turns.** Replace the 2.0.32-only check in `Runtime.background.ts` with checks of the behaviour itself: empty inbox, parent inactive, unchanged history. Keep the background-shell tests and add a 2.6.6 case.
3. **Approvals and questions.** Add a small module for observed children that reuses the mapping in `Runtime.family.interactions.ts`. Before showing or answering a request, confirm the child's parent, project and directory.
4. **Stop.** Block new work, interrupt the parent, list its children, interrupt each one, cancel queued input and questions, then list again to catch late starts. Include nested children, up to the existing limit of 32. Keep the thread blocked if any child is unconfirmed. Apply the same cleanup to archive and shutdown.
5. **Enable.** In `v2SharedToolPolicy`, allow `subagent` for `full-access` only. Update `Runtime.reconnect.ts:213-215`. Restore the deny rule before the next message when a thread leaves Full access, but never while a child runs.
6. **Later.** Once this is confirmed, propose removing the unused 2.0.26 patch route separately.

Exit: fixture tests for reports before and after `idle`, parallel, continued, failed and unknown children, answering requests, Stop races, partial Stop failure and restart.

### Phase 4: ACP subagents (Devin, Antigravity)

Depends on Phases 0 and 1.3. Paths are in `apps/server/src/provider/acp/` unless stated. Implement steps 2 to 7 first, and the opt-in in step 1 last.

1. **Opt in.** `AcpSessionRuntime.start.ts:72-89` copies only known capability keys and checks them against the v0.11.3 type. Add an optional `subagents` field to the runtime's capability options, spread it explicitly, and widen the local `satisfies` type to include it. Devin (`Layers/Devin/Adapter.startSession.ts:140`) and Antigravity (`AntigravityAcpSupport.ts`) pass `subagents: {}`. Cursor's `initialize` payload stays byte-identical; assert this in `AcpSessionRuntime.options.test.ts`.
2. **Session filter.** Today `AcpSessionRuntime.ts:251-259` passes every update to `handleSessionUpdate`, which never checks `params.sessionId` (`AcpSessionRuntime.sessionUpdate.ts:22-80`). So a child's updates would show up as the parent's reply. Add a filter before `handleSessionUpdate`:
   - The root session (set at `AcpSessionRuntime.start.ts:116-126`) goes through as today. Updates before the root ID is known also go through as today.
   - A known child goes to the subagent mapper.
   - Any other session ID is dropped with a debug log.
3. **Children.** A new `AcpSubagents.ts` keeps known children per runtime, learned only from `subagent_update` on the root or on a known child (nesting), up to 32. Each child has its own tool-call and text state, separate from the root's `toolCallsRef` and `assistantSegmentRef`. The mapper turns `subagent_update` and child activity (last tool, recent steps) into `providerSubagentEvent`, never into parent output.
4. **Approvals and questions.** The permission and elicitation handlers read the request's `sessionId`:
   - Root: unchanged.
   - Known child: shown in the parent thread, labelled with the subagent, and answered through the same JSON-RPC response.
   - Unknown session: rejected, as with any unowned request.
5. **Stop.** Add an optional session ID to the cancel method in `AcpSessionRuntime.methods.ts`, defaulting to the root. On Stop, cancel each live child whose `capabilities.cancel` is true, then the root. Children that cannot be cancelled are reported as unconfirmed.
6. **Fallback.** Where a vendor merges subagent activity into the parent session without a link, as Antigravity appears to do, show only what it reports and do not invent subagent entries.
7. **Chatting and later replies.** After the root prompt returns, a root update that arrives with no active turn opens a provider-initiated turn (Phase 1.1). It closes at the next prompt or the agent's end of turn. A user send while only subagents run is a normal prompt.
8. **Declaration.** Devin and Antigravity stay `gated` until a live capture confirms their data (Decisions). Their evidence text names the mapping tests.

Exit:

- Tests built from the spec's examples.
- A child update never appears in the parent's reply.
- An unknown session ID is dropped.
- Child approval routing and child cancel work.
- Agents that send no subagent data behave exactly as before.

### Phase 5: Muse

Depends on Phases 0 and 1.

- Map Muse subagent items to `providerSubagentEvent`.
- Show approvals with `subagentOrigin` in the parent thread.
- Wire Stop to `subagent/stop`, and set `stop: true`.
- Chatting and later replies need no new code. Muse turns started natively already map to their own `turn.started` (`Muse/Adapter.stream.turns.ts:34`), and Muse queues input natively.
- Evidence: `@muse-code/sdk` 1.4.14 `dist/src/msp.d.ts` has `subagentOrigin` (lines 223-224 and 335-341), subagent item fields (1087-1261), `ItemKind "subagent"` (1292) and the `subagent/*` methods.

Exit: Muse tests for subagent items, approvals and Stop.

### Phase 7: Grok Build (the `cursor` provider)

Added 23 December 2026, after the Cursor provider was upgraded to Grok Build (`60f38d9ad9a`) and the user asked to hook up Grok's subagents. Evidence: [the Grok Build subagents capture](/Users/youpele/DevWorld/bigbud/docs/validation/2026-12-23-grok-build-subagents-capture.md). Depends on Phase 4 (session filter, `AcpSubagents`, provider-initiated turns, child cancel). Paths are in `apps/server/src/provider/` unless stated.

1. **Grok host only.** Everything below applies when `Layers/Cursor/Provider.host.ts` resolves the Grok 2.x host. The legacy Cursor CLI keeps its byte-identical `initialize` and shows no subagents (its `subagent_spawned` / `subagent_state_update` frames are unverified and not handled).
2. **Opt in.** `acp/CursorAcpSupport.ts` passes `subagents: {}` for the Grok host, using the Phase 4.1 runtime option. Implement it last, after steps 3 to 6.
3. **Lifecycle frames.** Handle the `_x.ai/session_notification` extension notification (via the existing ext-notification route; follow how `acp/GrokBuildAcpExtension.ts` registers Grok's ext requests). Decode `params.update` leniently in a small Grok module; unknown `sessionUpdate` kinds are ignored.
   - `subagent_spawned` on the root session (or a known child, for nesting): register `child_session_id` as a known child in `AcpSubagents` (a new entry point next to the `subagent_update` one, not a copy of its state machine), status running, subject `description`, model from `_meta["x.ai/subagentModelName"]` or `model`, agent type `subagent_type`.
   - `subagent_finished`: `completed` → completed with `output` as result summary; `cancelled` → stopped; anything else, or an `error` without a known status → failed with `error` as the reason. Metrics from `tool_calls`, `turns`, `duration_ms`. Never treat an unknown status as success.
   - Child `session/update`s then route through the Phase 4.2 session filter to the child, never into the parent's reply.
4. **The parent's own reply.** A background child's completion wakes the parent with no prompt: root `user_message_chunk` (a `<system_notification>`), `agent_message_chunk`s, then `turn_completed` with `prompt_id` `subagent-completed-…`. That root output opens a provider-initiated turn (Phase 4.7). Close it on `turn_completed` for a prompt bigbud did not send, in addition to the quiet timer. The `<system_notification>` user chunk must not show as a user message.
5. **Stop.** On Stop, for each live Grok child call `_x.ai/subagent/cancel {sessionId: <root>, subagentId}`. `cancelled: true` or `outcome.kind: "not_found"` / `already_exited` counts as ended; an error or timeout is reported as unconfirmed. Then cancel the root as today. Per-row stop uses the same call.
6. **Restart / resume.** After `session/load` or resume on the Grok host, call `_x.ai/subagent/list_running {sessionId}` once and register any running children, so Stop can reach them. Failure is logged and ignored.
7. **Approvals.** The spawn approval is a normal root permission and needs no change. Child permission requests use the Phase 4.4 routing.
8. **Declaration.** Change `cursor` from `none` to `native` in `providerSubagents.capabilities.ts`, with evidence naming the capture record and the new tests, fields limited to what the capture shows (`status`, `subject`, `model`, `prompt`, `background`, `metrics`, `resultSummary`, `endedAt`), and `stop: true`. The evidence text says the legacy Cursor CLI shows no subagents.

Tests: fixtures built from `cap1.jsonl` to `cap3.jsonl` (foreground, background wake, cancel); legacy-host `initialize` unchanged; unknown notification kinds ignored; failure status mapping; Stop with `not_found` and with an error; resume listing. Also run the existing `Layers/Cursor` tests, which share the ACP runtime changed in Phase 4.

Exit: a Grok subagent appears in the card with its status and result, its output never enters the parent's reply, the parent's woken reply is its own turn that closes on `turn_completed`, Stop cancels running children, and legacy Cursor behaves as before.

### Phase 6: Declare and document

- Set OpenCode V2 and Muse to `native` in `provider/providerSubagents.capabilities.ts`, listing only the fields their evidence shows. Devin and Antigravity stay `gated` with updated evidence. Cursor (Grok Build) becomes `native` in Phase 7.
- Update provider docs and the changelog, including the OpenCode V2 permission decision.

## Risks And Decision Gates

- **Other threads' work:** the worktree has uncommitted changes from other threads, including `Claude/Adapter.stream.handlers*.ts` and `chat-view-prompt-queue.hooks.ts`. Keep those edits intact. Commit only this plan's changes.

- **Unprompted turns:** a missed or doubled turn shows the reply twice or not at all. The shared helper and its restart tests must land before any provider uses it.
- **ACP routing:** today no code filters updates by session ID, and an unknown update kind closes the connection. Opting in to subagents before Phase 1.3 and the Phase 4.2 filter would break Devin or Antigravity threads, so the opt-in comes last within Phase 4.
- **Wider permissions (OpenCode V2):** accepted for Full access only.
- **Changing vendor formats:** Devin's keys are undocumented. Unrecognised data keeps today's behaviour and is never treated as success.
- **Busy parent:** a message sent while the parent replies to a subagent waits until that reply ends.
- **Rollback:** each provider can return to `gated` by removing the opt-in or restoring its deny rule. Phase 1 code stays.

## Testing And Validation

### Existing tests that change on purpose

| Test                                                                                                                                                                                                           | Change                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `provider/Layers/OpencodeV2/Runtime.policy.shared.paths.test.ts`, `Subagents.native.permissions.test.ts`, `Subagents.production.modes.test.ts`, `Subagents.prerequisites.test.ts`, `Runtime.subagents.test.ts` | Deny stays asserted for every mode except local Full access, which now allows `subagent` |
| `Runtime.accessModes.native.test.ts:138` and other `subagent` advertisement checks                                                                                                                             | Updated only where the Full-access policy is under test                                  |
| `Runtime.background.*.test.ts` (2.0.32 cases)                                                                                                                                                                  | Keep the 2.0.32 cases and add 2.6.6 cases for the behaviour-based check                  |
| `provider/Layers/Muse/Adapter.lifecycle.test.ts:329`                                                                                                                                                           | Expects `native`                                                                         |
| `provider/providerSubagents.antigravity.test.ts`, `providerSubagents.conformance.test.ts:61-68`                                                                                                                | Antigravity stays `gated`; the evidence text check is updated to the new wording         |
| Pi `Adapter.stream.turnLifecycle` / `liveText` tests                                                                                                                                                           | Output with no active turn now opens a provider-initiated turn instead of appending      |
| Claude synthetic-turn tests                                                                                                                                                                                    | Unchanged                                                                                |

Any other test that fails must be investigated, not rewritten to pass.

### Commands

Run only focused tests while implementing, for example:

```sh
bun run --cwd apps/server vitest run src/provider/providerSubagents.conformance.test.ts
bun run --cwd apps/server vitest run src/provider/Layers/OpencodeV2/Runtime.background.projection.test.ts
bun run --cwd apps/web test:browser src/components/chat/composer/ComposerPrimaryActions.subagents.browser.tsx
```

Also run explicit-path formatting and lint, the 400-line check, and the affected package typechecks. Full-suite checks need approval.

Manual checks in the desktop app for each provider: one subagent, two in parallel, chatting while one runs, the parent's later reply, an approval, a question, Stop mid-run, restart mid-run, and a normal turn without subagents.

## Acceptance Criteria

| Provider              | Final capability                                | Subagents in card                      | Chat while they run      | Parent's own reply                   | Approvals and questions      | Stop                               |
| --------------------- | ----------------------------------------------- | -------------------------------------- | ------------------------ | ------------------------------------ | ---------------------------- | ---------------------------------- |
| Claude, CLIProxy      | `native` (unchanged)                            | Yes                                    | Yes, Send shown          | Own turn (unchanged)                 | Unchanged                    | Unchanged                          |
| Pi                    | `native`                                        | Yes                                    | Yes, Send shown          | Own turn (new)                       | Unchanged                    | Unchanged                          |
| Oh My Pi              | `native`                                        | Yes                                    | Unchanged until captured | Unchanged until captured             | Unchanged                    | Unchanged                          |
| Codex                 | `native`                                        | Yes                                    | Yes, Send shown          | Unchanged                            | Unchanged                    | Unchanged                          |
| OpenCode V2           | `native` (local Full access)                    | Yes                                    | Yes                      | Own turn                             | In parent thread             | Ends children, or says unconfirmed |
| Devin, Antigravity    | `gated` until captured                          | When the agent sends ACP subagent data | Yes                      | Own turn                             | In parent thread when linked | `session/cancel` on children       |
| Muse                  | `native`                                        | Yes                                    | Yes (native queue)       | Own turn (native)                    | In parent thread             | `subagent/stop`                    |
| Grok Build (`cursor`) | `native` (Grok 2.x host; legacy CLI shows none) | Yes                                    | Yes                      | Own turn, closes on `turn_completed` | In parent thread             | `_x.ai/subagent/cancel`            |

- Every provider with exposed subagent data shows its subagents' names and status.
- The user can send and receive messages while subagents run, and the composer shows Send.
- A reply the parent starts on its own appears once, as its own turn, including after a restart.
- Subagent approvals and questions can be answered from the parent thread where the provider supports them.
- After Stop, no subagent is running, or the thread says Stop is unconfirmed.
- OpenCode V2 still denies subagents outside local Full access.
- Providers without subagent data behave exactly as before.

## Open Questions

- What do failed and cancelled reports look like for each provider? Phase 0.
