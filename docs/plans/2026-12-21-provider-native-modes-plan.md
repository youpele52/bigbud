# Provider-Native Modes In The Composer

> **Status:** Proposed — product decisions are settled and Phases 1–2 can be handed off; Phases 3–5 are gated per provider on the Phase 0 live evidence.

**Date:** 21 December, 2026
**Owner:** Planner agent (handoff to an implementer agent)
**Created:** 2026-12-21 10:43 CET
**Last modified:** 2026-12-21 11:45 CET (added saved access defaults, settled decision 7, after the user's third round of answers)
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected:** branch `dev`, commit `78d33d825e9f8ad837f0ea82c2502305ee6e68ea`, 134 uncommitted files (other threads' in-progress work, several under `apps/server/src/provider/`)

## Summary

Today every provider shares two app-wide menus: **Mode** (Chat, Plan) and **Access** (Supervised, Auto-accept edits, Full access). They are translated to each provider by hard-coded tables and name guessing. The result is inaccurate: Plan does nothing on Copilot and Pi, "Auto-accept edits" behaves like "Supervised" on Copilot, and real native modes (Claude `auto`, Copilot `autopilot`, OpenCode custom primary agents, Codex permission profiles) cannot be reached.

This plan replaces the two hard-coded menus with **mode groups published per provider**, discovered the same way models are discovered. The composer renders whatever groups the selected provider publishes and applies a change natively. bigbud's three-level access value survives only as a hidden, derived safety level so that every existing bigbud gate keeps working.

## Related Work

- None identified. The request came directly from the user in a chat thread with a screenshot of the composer "…" menu; no note or Kanban card was referenced.
- Pattern source: [Model discovery recovery](/Users/youpele/DevWorld/bigbud/docs/plans/2026-09-30-model-discovery-recovery.md) and [Create-thread model choice](/Users/youpele/DevWorld/bigbud/docs/plans/2026-10-15-create-thread-model-choice-plan.md).
- Affected by: [Provider upgrade plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-18-provider-upgrade-plan.md) and [Antigravity ACP provider plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-18-antigravity-acp-provider-plan.md) — both touch the same adapters; coordinate before Phase 3.

## Problem

Observed in the repository at the inspected commit:

- The menu is hard-coded: `apps/web/src/components/chat/common/CompactComposerControlsMenu.tsx:67-81` (Mode) and `:94-117` (Access).
- The enums are app-wide constants: `packages/contracts/src/constants/runtime.constant.ts:8,24`.
- Only Muse declares what it supports (`apps/server/src/provider/Layers/Muse/Provider.ts:55-56`); every other provider leaves `supportedRuntimeModes` / `supportedInteractionModes` unset, so the menu offers choices that do nothing.
- Native mode information is fetched and then thrown away:
  - ACP (Cursor, Devin, Antigravity): `availableModes` / `currentModeId` are parsed into memory (`apps/server/src/provider/acp/AcpRuntimeModel.ts:108-137`), a mode is picked by alias matching (`apps/server/src/provider/acp/acpSessionModes.ts:8-46`), and agent-initiated `ModeChanged` events are discarded (`Layers/Cursor/Adapter.startSession.events.ts:93`, Devin same, Antigravity `:118`).
  - OpenCode: `agent.list` is called but the `mode: primary|subagent|all` field is dropped (`Layers/OpencodeV2/Development.provider.ts:104-111,179-189`); Plan is rejected (`Runtime.input.ts:16-17`).
  - Muse: `permissionProfile/list` is used only to check that `:ask-me` exists (`Layers/Muse/Provider.discovery.ts:180-191`).
  - Copilot: the SDK's `session.rpc.mode.get/set` and `session.mode_changed` are unused; Plan is silently ignored.
  - Claude: the SDK-reported `permissionMode` in init/status messages is dropped (`Layers/Claude/Adapter.stream.system.ts:84-121`).
- Changing Access always restarts the provider session (`apps/server/src/orchestration/Layers/ProviderCommandReactorSessionOps.ts:191`), even for providers that can switch natively.

## Goals

- The composer shows, per provider, the modes that provider actually has, with the provider's own names.
- Selecting a mode applies it to the live session natively where the provider supports that, otherwise at the next turn or by the existing resume-restart.
- The mode list refreshes dynamically and is cached, like the model list.
- Each provider remembers its own selection; switching provider never carries a selection across.
- Providers with no native permission levels show bigbud's own Access levels and receive bigbud's level directly.
- Every existing bigbud safety gate keeps its current behaviour.
- Existing threads, drafts, automations, peer pairings and tool callers keep working without data loss.

## Non-Goals

- Redesigning bigbud's own gates (computer-use, peer ceilings, workspace isolation, scheduler admission).
- Changing the peer wire format or the `create_thread` / automation inputs.
- Per-model mode lists. Groups are per provider; a per-model extension can follow if a provider proves to need it.
- Making "Auto-accept edits" real on Copilot, where it is identical to Supervised today.
- Sidecar, Orchestrate, Effort and "Show tasks" menu entries.
- Removing the persisted `runtime_mode` / `interaction_mode` columns.

## Settled Decisions (user, 21 December 2026)

1. **Native groups.** Each provider publishes one or more labelled groups exactly as it models them (Claude: one list; Codex: Mode and Permissions). No flat merged list.
2. **Hidden access level.** The three-level value stays internal. In the user's words: "if bigbud has full access, it should be able to pass this to the providers that needs it, of course the providers should be able to ask for more permission if bigbud itself wasnt given full permission. and if one of the providers gets a full permission, it should be transfered to bigbud. but not to other providers, since they have their own toggle or menu." Read as:
   - The level is derived from the selected provider option and drives bigbud's own gates for that thread.
   - A provider given full access raises bigbud's level for that thread only. Other providers keep their own selection.
   - Below full access, a provider asks and the user decides. This also covers an agent that tries to move itself into a more permissive mode: it is a request the user confirms, never an automatic raise.
3. **bigbud Access as the fallback.** In the user's words: "if a Pi or other provider has no native permission levels, display bigbud permission level, and they should use permission directly from bigbud." Such a provider shows bigbud's Access list and receives bigbud's level directly.
4. **Saved plan** at this path.
5. **Child threads copy the parent's level.** A forked or delegated child gets the option equivalent to the parent's level, also on a different provider, as today. Since 22 December 2026 a child also keeps following its parent's access after creation, until it is changed by hand: see `/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-22-child-access-follows-parent-plan.md`.
6. **Shift+Tab stays a plan toggle.** It switches between the previous option and the provider's plan option; other modes are chosen from the menu.
7. **Saved bigbud-wide access default, chosen at first launch.** The user's words: "when a user launches the app for the first, by default they are asked to give permission and access to bigbud, full access is recommended esp for computer-use. Regardless of what the user select this should be ... persisted ... Of course can be changed at any given time. This access or its equivalent should be the default for all providers, until the user changes it. And of course the user should be able to change access or permission per provider."
   - The first-launch prompt today asks only about **file** access (`apps/web/src/components/file-access/FileAccessLevelChoice.tsx`), which is a different permission. A separate **agent access** step is added (user decision, 21 December 2026). Full access is marked recommended, and the step mentions computer-use.
   - The answer is saved as a bigbud-wide default and is changeable at any time in Settings.
   - Each provider starts from its equivalent of that default. The user can override it per provider in Settings → Providers, and the override is saved.
   - Changing access in a thread's composer changes **that thread only** and does not alter any saved default (user decision, 21 December 2026).
   - Users who never answer, including existing installs, get Full access, which is today's behaviour.

Planner defaults (not user decisions, reversible):

- A provider lists only the bigbud Access levels its adapter genuinely distinguishes. Evidence today: Cursor and Devin distinguish all three (Supervised selects the native `ask` mode; Auto-accept edits selects the agent mode with prompts; Full access selects the agent mode and auto-approves — `Layers/Cursor/Adapter.helpers.ts:214-229`, `Adapter.startSession.ts:176-194`). Copilot distinguishes two (Auto-accept edits is identical to Supervised). Pi distinguishes two. Muse supports one.
- A thread that holds a level its provider no longer lists keeps running with the identical behaviour and shows the equivalent listed option (Copilot Auto-accept edits shows as Supervised).
- Leaving a plan option returns to the option that was selected before plan, as today.

## Current State

### How each provider maps the two enums today

| Provider         | Transport                                        | Access today                                                                                                                                                                       | Plan today                                                                | Native list available                                                                                                                         |
| ---------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude, CliProxy | `@anthropic-ai/claude-agent-sdk` 0.3.352         | Start option `permissionMode` (`Layers/Claude/Adapter.session.permissions.ts:3-12`)                                                                                                | `query.setPermissionMode("plan")` per turn (`Adapter.sendTurn.ts:87-108`) | Fixed SDK enum `default, acceptEdits, bypassPermissions, plan, dontAsk, auto`; no runtime list call                                           |
| Codex            | app-server JSON-RPC, qualified 0.164.0 / 0.166.0 | `approvalPolicy` + `sandbox`, sent at start and on every `turn/start` (`apps/server/src/codex/codexAppServerManager.utils.ts:17-53`)                                               | `collaborationMode` per turn (`codexModeInstructions.ts:193-226`)         | `collaborationMode/list` (experimental) and `permissionProfile/list` exist in the installed CLI 0.177.4 schema; not verified on 0.164 / 0.166 |
| Copilot          | `@github/copilot-sdk` 1.0.28                     | Only `full-access` auto-approves after 5 s (`Layers/Copilot/Adapter.session.config.ts:78-128`)                                                                                     | Ignored                                                                   | `SessionMode = interactive, plan, autopilot`, `mode.get/set`, `session.mode_changed`                                                          |
| Cursor, Devin    | ACP via `packages/effect-acp`                    | Alias match to `ask` or an implement mode, plus bigbud auto-reply (`Layers/Cursor/Adapter.helpers.ts:205-230`, `Layers/Devin/Adapter.helpers.ts:122-195`)                          | Alias match to a plan mode per turn                                       | `availableModes`, mode config options, `current_mode_update`                                                                                  |
| Antigravity      | ACP                                              | bigbud policy only (`acp/acpPermissionPolicy.ts:54-81`); native `auto, accept-edits, yolo, auto_edit` are deliberately never selected (`Layers/Antigravity/Adapter.helpers.ts:44`) | Plan mode via config option                                               | Same as ACP                                                                                                                                   |
| OpenCode         | `@opencode/client` 2.6.4                         | bigbud-written permission ruleset (`Layers/OpencodeV2/Runtime.policy*.ts`)                                                                                                         | Rejected                                                                  | `agent.list` with primary agents                                                                                                              |
| Muse             | `@muse-code/sdk` 1.4.14                          | Only `auto-accept-edits` (`Layers/Muse/Provider.permissions.ts:31-40`)                                                                                                             | Rejected                                                                  | `permissionProfile/list`                                                                                                                      |
| Pi               | Pi RPC 1.10.0                                    | `full-access` auto-answers confirm prompts (`Layers/Pi/Adapter.stream.handlers.userInput.ts:192-201`)                                                                              | Ignored                                                                   | None                                                                                                                                          |

Known defect to carry into Phase 0: `runtime.setMode(id)` sends `session/set_config_option` with config id `"mode"` and never `session/set_mode` (`apps/server/src/provider/acp/AcpSessionRuntime.methods.ts:244-256`); `effect-acp` has no `setSessionMode` client method. An agent that only implements `session/set_mode` would reject it. Not tested live.

### bigbud's own uses of the access level (must keep working)

- Computer-use mutating actions require `full-access`: `apps/server/src/orchestration-tools/ThreadComputerUseTools.ts:186`, `ThreadComputerUseTools.v2.ts:115`.
- Peer permission ceilings and ordering: `packages/contracts/src/server/remotePeer.ts:47-61`, `apps/server/src/peer-orchestration/peerPermission.narrowing.ts:20-61`, `orchestration-tools/peerDispatch.delegate.ts:108-113`, `peer-orchestration/peerPairing.ts:84,225`.
- Workspace isolation runs only under `approval-required`: `apps/server/src/workspace-access/WorkspaceTurnRuntime.ts:68,185`, `WorkspaceWorker*.ts`, and the provider "destination" paths (Claude `Adapter.destination.session.ts:46,103`, Codex `codexAppServerManager.destination.ts:86`, Copilot `Adapter.destination.session.ts:91`, Pi `Adapter.destination.session.ts:135`).
- OpenCode scheduled runs require `full-access`: `orchestration/Layers/SchedulerReactor.admission.ts:16`.
- Queue grouping and admission by Access and Mode: `orchestration/QueuedPromptPolicy.logic.ts:81-125`, `ThreadPromptAdmission.logic.ts:170-278`.
- Plan-specific behaviour keyed on `interactionMode === "plan"`: `ThreadWorkflowStatus.logic.ts:265`, `PromptSuggestionReactor.logic.ts:53`, Claude `ExitPlanMode` interception (`Layers/Claude/Adapter.approval.ts:136-156`), the web plan flows (`ChatView.planHandlers.logic.ts:142,161`, `ChatView.planFollowUp.ts:92-123`).
- Hard-coded `approval-required` callers: `git/Layers/ClaudeTextGeneration.ts:126`, `maintenance/repair/Repair.start.ts:106-107`, `remote-backend/peerRoutes.ts:99`, `provider/Layers/ProviderService.backgroundReview.ts:98`.

### The model-discovery pipeline to copy

- Contract: `ServerProvider` in `packages/contracts/src/server/server.providers.ts:197-262`; option shape `EffortOption` and origin `EffortMetadataOrigin` in `packages/contracts/src/core/model.ts:115-131`.
- Snapshot service: `apps/server/src/provider/makeManagedServerProvider.ts:24-272` (`discoverSnapshot`, `decorateSnapshot`, `enrichSnapshot`).
- Shared snapshot fields and static capability table: `apps/server/src/provider/providerSnapshot.ts:174-222`, `apps/server/src/provider/providerSessionModelSwitch.ts:14-28` (a test fails if adapter and table drift).
- ACP probe sessions already read `configOptions`: `apps/server/src/provider/acp/acpModelConfigOptions.ts:17-81`, `Layers/Devin/Provider.discovery.ts:43-123`, `Layers/Antigravity/Provider.discovery.ts:45-74`.
- Disk cache: `apps/server/src/provider/effortCache/effortCache.persist.ts:58-60`.
- Registry and push: `Layers/ProviderRegistry.ts:93-297`, `apps/server/src/ws/wsStreams.ts:185,212-217,255` (`providerStatuses` on `subscribeServerConfig`).
- Web: `apps/web/src/rpc/serverState.ts:115-172`, `useServerProviders()` at `:318`; effort menu path `models/provider/provider.models.ts:78` → `components/chat/provider/TraitsPicker.logic.ts:76-124`.
- Mobile: `apps/mobile-web/src/hooks/useMobileServerConfig.logic.ts:24-39`.

### Blast radius

About 360 source files and 680 test files mention the two enums. Nine persisted columns carry them; the latest migration is `212_WorkspaceIsolationPiFences.ts`. This is why the plan keeps both enums as derived internal values instead of removing them.

## Design

### Mode groups (contract)

Add to `ServerProvider` an optional `modeGroups` array. Absent means "older server: render the legacy menus".

```
ServerProviderModeGroup {
  id            // stable per provider, e.g. "mode", "permissions", "agent", "access"
  label         // provider's own wording
  origin        // "native" | "bigbud"      (bigbud = decision 3 fallback)
  source        // "seed" | "live" | "cache"
  apply         // "in-session" | "next-turn" | "restart-session"
  carriesAccess // true when the group's options express a permission level
  options: ServerProviderModeOption[]
  legacySelection // Record<"<runtimeMode>:<interactionMode>", optionId>, all six keys
}
ServerProviderModeOption {
  id, label, description?, isDefault?
  available?, unavailableReason?
  grantsAccess      // RuntimeMode this option proves for bigbud's own gates
  requiresAccess    // RuntimeMode a caller must hold to select it (ceilings)
  interaction?      // "plan" when the option is the provider's planning mode
}
```

Two access tags are needed because unknown native modes must be safe in both directions:

- `grantsAccess` unlocks bigbud gates. Unknown or unclassified option → `approval-required` (unlocks nothing).
- `requiresAccess` is checked against ceilings (peers, automations, isolation eligibility). Unknown or unclassified option → `full-access` (treated as most permissive).

Classification lives in a per-adapter table keyed by native option id, next to the adapter, in the style of `providerSessionModelSwitch.ts`.

`legacySelection` publishes today's mapping as data, so the web app, the mobile app and the server all translate the two legacy enums without calling an adapter.

### Selection and derived values

- A thread stores `providerModeSelection: Record<groupId, { option, base? }>` for its provider.
- `base` exists only for a plan-tagged option inside a group with `carriesAccess` (Claude's single list). It holds the option to return to when plan ends, and it is the option whose access tags count while planning. This preserves today's behaviour where Plan is an overlay on the access level: Full access plus Plan still derives `full-access`, does not restart the session, and does not make the thread eligible for workspace isolation.
- Derivation, from the selection and the provider's groups:
  - `runtimeMode` = the lowest `grantsAccess` across groups with `carriesAccess`, using `base` where present (a provider is only as open as its tightest axis).
  - `interactionMode` = `plan` if any selected option has `interaction: "plan"`, else `default`.
- The derived values are written to the existing columns and fields. Every consumer listed under "bigbud's own uses" is untouched, including usage attribution by interaction mode (`apps/server/src/persistence/ProjectionTurnRequestUsage.ts:42`).
- `selectionFromLegacy(groups, runtimeMode, interactionMode)` is a pure function over the published `legacySelection` data. It is used for threads with no stored selection, for `create_thread`, automations, peers and any caller that still supplies the two enums. For a plan-tagged option in a `carriesAccess` group it sets `base` from the same level's `:default` entry, so `legacySelection` itself only needs option ids. Round-trip rule: for each of the six legacy combinations a provider lists, deriving from `selectionFromLegacy` returns the same two values.
- The pure functions (derivation, `selectionFromLegacy`, selection validation, ceiling check) live in a new `packages/shared/src/providerModes.ts` with the subpath export `@bigbud/shared/providerModes`, so server, web and mobile-web share one implementation. Schemas stay in `packages/contracts`.
- The web draft keeps one selection per provider, so switching provider in a draft restores that provider's last choice (decision 2). A provider with no remembered choice in the draft starts from its **effective default** (see "Saved access defaults").

### Saved access defaults (settled decision 7)

- Stored in server settings so that server-created threads (`create_thread`, automations, mobile, scheduler) use the same defaults as the web app. Defaults are not stored in client settings.
  - `defaultAgentAccess: RuntimeMode` at the top level of `ServerSettings` (`packages/contracts/src/core/settings.ts`). It decodes to `DEFAULT_RUNTIME_MODE` (`full-access`) when absent, so existing installs keep today's behaviour.
  - `hasSeenAgentAccessPrompt: boolean` in client settings, next to `hasSeenFileAccessPrompt` (`settings.ts:171`).
  - Per-provider override `defaultModeSelection?: Record<groupId, optionId>` inside each `providers.<kind>` settings struct (`settings.ts:311-325`). It is optional, and absent means "follow the bigbud-wide default".
  - `settings.ts` is 389 lines, so the new fields go in a new `packages/contracts/src/core/settings.agentAccess.ts`, which `settings.ts` imports.
- **Effective default** for a provider:
  1. Its saved override, after validation against the published groups. An option that is no longer published is ignored with an amber note in Settings.
  2. Otherwise `selectionFromLegacy(groups, defaultAgentAccess, "default")`.
  3. If the provider does not list that level (for example Muse), the closest listed level that is **not more permissive**. If no such level exists, the provider's lowest listed level, and the UI shows that it differs from the bigbud-wide default.
- The effective default is computed by one shared function `effectiveDefaultSelection` in `packages/shared/src/providerModes.ts`. It is used by:
  - `apps/web/src/hooks/useHandleNewThread.ts:349`
  - `apps/web/src/routes/-__root.startup-fresh-draft.ts:33`
  - the mascot draft (`apps/web/src/components/floating-assistant/MascotStateCoordinator.logic.ts:55`)
  - server thread creation where no mode is supplied
    These callers replace their direct use of `DEFAULT_RUNTIME_MODE`. The contract decoding defaults (`orchestration.thread.ts:122`, `orchestration.events.thread.ts:61,197`, `orchestration.commands.client.ts:125`) stay on the constant: they describe how old stored data decodes, not what a new thread should start with.
- Existing threads keep their stored selection. Changing a default never rewrites existing threads.
- Child threads still follow settled decision 5 (copy the parent's level), not the defaults.

### Applying a change

- Two command variants, following the existing `ClientThreadTurnStartCommand` / `ThreadTurnStartCommand` precedent (`packages/contracts/src/orchestration/orchestration.commands.client.ts:111,189`):
  - Client command `thread.provider-modes.set { threadId, selection }`.
  - Dispatchable command with the same type that additionally requires `runtimeMode` and `interactionMode`.
  - Event `thread.provider-modes-set { selection, runtimeMode, interactionMode }`.
- **Validation seam.** The decider is pure over command and read model (`apps/server/src/orchestration/decider.ts:20-43`) and cannot read the provider registry. Validation and derivation therefore happen before dispatch, in one server helper `apps/server/src/orchestration/providerModeCommand.ts` (`resolveProviderModeCommand`). It reads the thread's provider and current selection through the engine (as `Normalizer.attachments.ts:34-36` does), reads the current groups from `ProviderRegistry`, rejects unknown or unavailable options, and returns the dispatchable command. The decider only copies the values into the event, so replay is independent of later changes to the published groups.
  - Client path: the normaliser (`normalizeDispatchCommand`, `apps/server/src/orchestration/Normalizer.ts:27`, called from `ws/wsRpcHandlers.orchestrationServer.ts:178` and `ws/ws.mobile.ts:192`) calls the helper from a new `Normalizer.providerModes.ts`. This needs `ProviderRegistry` provided to the normaliser in `apps/server/src/ws/wsRpcContext.ts:345-348`; it is already in scope there at `:113`.
  - Server path: every server-originated dispatch (create-thread tools, the reactor, Phase 4 agent-initiated updates) bypasses the normaliser and must build its command through the same helper.
  - Selections carried on `thread.turn.start` and `thread.message.submit` are validated by the same helper. This is the "re-validated at turn start" step in the risk table.
- **Ceilings** stay where they are enforced today (peer dispatch and pairing, automation create). Those callers add a `requiresAccess` comparison using the shared ceiling check; the decider gains no ceiling logic.
- The reactor consults the group's `apply`:
  - `in-session`: call the adapter's new `setProviderModes` and do not restart.
  - `next-turn`: no restart; the selection rides the next `sendTurn`. Where an adapter keeps the level in its in-memory session (Codex reads `context.session.runtimeMode`, and `ProviderSendTurnInput` has no `runtimeMode`), the reconcile below calls `setProviderModes` so the adapter updates that session before the turn.
  - `restart-session`: the existing resume-restart path (`ProviderCommandReactorSessionOps.ts:237-270`), unchanged, including its ongoing-work refusal and restore-on-failure.
- **Session reuse must become apply-aware.** `ensureSessionForThread` runs on every turn start and restarts whenever the derived level differs from the live session's (`ProviderCommandReactorSessionOps.ts:191`), and Codex `turn/start` reads the access level from the session context, not from the turn input (`apps/server/src/codex/codexAppServerManager.turn.ts:135-137`). For a change whose groups are all `in-session` or `next-turn`, the reactor must instead update the live session's `runtimeMode`, re-bind it to the thread and update the provider-session-runtime row, without restarting and without advancing the session epoch (the same reconcile already done at `:227-235`). Isolated "destination" sessions always restart.
- **Failure and uncertainty for `in-session`.**
  - A lowering or sideways change takes effect in bigbud's gates immediately.
  - A raise is detected by the helper above, by comparing the new derived level with the thread's current one. The set event then carries the new selection as `pendingSelection` and keeps the previous `selection`, `runtimeMode` and `interactionMode`. The thread read model exposes `pendingSelection` so the menu can show the choice as applying.
  - After the adapter confirms the applied mode, the reactor dispatches the internal command `thread.provider-modes.confirm`, which promotes `pendingSelection` and the derived values.
  - On failure or timeout the reactor dispatches a set command that clears `pendingSelection` and records an amber thread activity stating that the mode did not change.
  - After a reconnect or server restart an unconfirmed raise is treated as not applied: the selection is re-sent at the next turn start and confirmed there.
  - A change requested while a turn is running follows the existing ongoing-work rule for that provider.
  - No Phase 1 or Phase 2 seed is `in-session`, so this mechanism is built and tested with the first `in-session` provider (Claude, Phase 3 step 1). Phase 2 only reserves the optional `pendingSelection` field in the schemas.
- The legacy commands `thread.runtime-mode.set` and `thread.interaction-mode.set` stay accepted. The normaliser translates them through `selectionFromLegacy` and merges the result into the stored selection (the only non-test dispatcher is `chat-view-runtime.persist.ts:52,62`). Older clients ignore the new event type and keep reading the two derived fields, which every new event also updates.

### Agent-initiated changes

When the provider reports that the agent changed its own mode, the selection is updated and the menu follows. Per settled decision 2, a change that would raise `grantsAccess` is a request: it is surfaced through the existing approval card and bigbud's derived level rises only after the user approves. A lowering or sideways change applies immediately.

## Phases

### Phase 0: Live evidence (no product code)

Goal: replace the three unverified facts with recorded evidence before any native adoption.

Capture, into `docs/validation/` with outputs kept outside the repo until reviewed:

1. For Cursor, Devin and Antigravity: the real `modes.availableModes` and mode-category `configOptions` from a session setup response, and whether `session/set_config_option("mode")` is accepted when the agent advertises only legacy modes.
2. For Codex: whether `collaborationMode/list` and `permissionProfile/list` exist on 0.164.0 and 0.166.0, and their real responses on the qualified version (`codex app-server generate-json-schema --experimental --out <tmp dir>` plus one live call).
3. For Copilot: that `mode.set` to `plan` and `autopilot` is honoured and `session.mode_changed` fires.
4. For Claude: which `PermissionMode` values the account can actually enter (`auto` availability) and that `setPermissionMode` returns the applied mode for each.
5. For OpenCode: the primary agents returned by `agent.list` and that `session.prompt` accepts an `agent` field under the current permission ruleset.

Exit: a short evidence record per provider. A provider without evidence stays on its Phase 1 seed.

These are live provider calls; obtain the user's go-ahead before running them.

### Phase 1: Publish and render groups, no behaviour change

Independently shippable. Every provider publishes a **seed** that describes exactly what its adapter does today.

- Contracts: add `ServerProviderModeGroup` / `ServerProviderModeOption` in a new `packages/contracts/src/server/server.providerModes.ts` and the optional `modeGroups` field on `ServerProvider`. Schema tests for decode of absent, seed and live shapes.
- Server: new `apps/server/src/provider/providerModeGroups.ts` holding the shared bigbud Access group builder and the Chat/Plan seed builder, plus one seed entry per provider. Stamp it in `providerSnapshot.ts` `buildServerProvider`. Add a drift test in the style of the `providerSessionModelSwitch` test.
- Seed `apply` values mirror today: the Access group is `restart-session`; the Mode group is `next-turn` (an interaction-mode change never restarts today).
- Seeds must be honest:
  - Access group lists only levels the adapter distinguishes (Cursor, Devin, Claude, CliProxy, Codex, Antigravity, OpenCode: all three; Copilot and Pi: Supervised and Full access; Muse: Auto-accept edits only).
  - The Mode group appears only where Plan really works (Claude, CliProxy, Codex, Cursor, Devin, Antigravity). It is absent for Copilot, Pi, OpenCode and Muse.
- Web: split `CompactComposerControlsMenu.tsx` so the Mode and Access sections are replaced by one `ComposerModeGroups` component that renders a radio group per published group, falling back to the current hard-coded sections when `modeGroups` is absent. Menu order stays: Effort, native mode groups, Sidecar / Orchestrate, access-meaning groups, Show tasks. Keep `text-sm` / `text-xs` conventions and the existing `unsupportedModeReason` line.
- Add `packages/shared/src/providerModes.ts` (derivation and `selectionFromLegacy`) with its subpath export in this phase. Selecting an option still dispatches the existing two commands, using the shared derivation as the client mapper, so the server is unchanged beyond publishing.
- Update `chat-view-provider-switch.logic.ts` to snap using groups when present.
- Saved access defaults (settled decision 7):
  - Add the settings fields in `settings.agentAccess.ts` and `effectiveDefaultSelection` in `packages/shared/src/providerModes.ts`, and switch the new-thread callers listed above to use it.
  - Add the first-launch step `"agent-access"` to `welcomeTourSteps` (`apps/web/src/components/welcome-tour/WelcomeTourDialog.logic.ts`) after `"file-access"`. Its component is `components/agent-access/AgentAccessLevelChoice.tsx`, styled like `FileAccessLevelChoice.tsx`: three cards, Full access recommended, with one line on computer-use. Answering writes `defaultAgentAccess` and `hasSeenAgentAccessPrompt`. `WELCOME_TOUR_SEEN_PATCH` also marks the new prompt as seen, so skipping the tour keeps Full access.
  - Existing users who already finished the tour are not interrupted. They keep Full access and can change it in Settings.
  - Settings: a "Default agent access" control in the existing AI settings area, plus a per-provider "Default access" control in each provider's settings that lists that provider's published groups with "Use bigbud default" as the first option.
  - In Phase 1 the per-provider override can only hold bigbud Access options, since seeds are not native yet. Phase 3 widens it to native options for each provider as it is adopted.

Exit: menus differ per provider, nothing a user could do before is lost except choices that were already no-ops, and all existing tests pass.

### Phase 2: Selection as first-class thread state

- Contracts: `providerModeSelection` on the thread read model, thread create, message submit / turn start, bootstrap and catalog schemas (all optional); the new command and event.
- Persistence: migration `213_ProjectionThreadsProviderModeSelection.ts` adding a nullable TEXT JSON column to the threads projection and to the provider session runtime table; register it in `Migrations.ts`. No backfill: null means "derive from legacy columns".
- Orchestration:
  - `providerModeCommand.ts` and `Normalizer.providerModes.ts`, plus the `ProviderRegistry` wiring in `wsRpcContext.ts` (see "Validation seam").
  - `deciderThreads.providerModes.ts` for the set command (the confirm command arrives in Phase 3); thread projector and `Layers/ProjectionPipeline.projector.threads.ts` handle the new event and keep the two legacy columns in step.
  - Reactor handler `ProviderCommandReactorHandlers.providerModes.ts` choosing next-turn or restart (in-session arrives in Phase 3).
  - Apply-aware session reuse in a new `ProviderCommandReactorSessionOps.modeReconcile.ts`, called from `ensureSessionForThread`.
  - Queue release (`deciderThreads.turn.queue.release.ts:93-109`) emits the new event alongside the mode-set events it emits today.
- Adapter interface (`apps/server/src/provider/Services/ProviderAdapter.ts`): add optional `setProviderModes`; pass `providerModeSelection` in session-start and send-turn inputs (`packages/contracts/src/orchestration/provider.ts`). All adapters initially ignore the selection and keep using the derived enums, so behaviour is still unchanged.
- Tools, automation, peers: no input changes; they resolve through `selectionFromLegacy`. Ceiling checks additionally compare `requiresAccess`.
- Fork, branch copy and delegation (`deciderThreads.fork.ts:78-79`, `deciderThreads.fork.carry.ts:90`, `orchestration-tools/ThreadOrchestrationTools.createThread.modelChoice.ts:174`): a child on the same provider copies the parent's selection. A child on a different provider copies the parent's derived level and interaction mode and stores a null selection (settled decision 5); null already means "derive from the legacy values", so the pure decider needs no access to the groups. The existing Muse downgrade stays.
- Client reducers handle the new event: `apps/web/src/stores/main/events.store.threads.meta.ts` and `apps/mobile-web/src/logic/mobileOrchestrationEvents.logic.ts`.
- Files near the 400-line limit must be split as part of the edit, not grown: `apps/web/src/stores/composer/types.store.ts` (389), `apps/server/src/persistence/Layers/ProviderSessionRuntime.ts` (395), `apps/server/src/orchestration/deciderThreads.lifecycle.ts` (386), `apps/server/src/orchestration/Layers/ProviderCommandReactorSessionOps.ts` (382), `apps/server/src/orchestration/Normalizer.ts` (394, the new branch lives in `Normalizer.providerModes.ts` and the dispatcher only delegates), `apps/server/src/orchestration/Layers/ProjectionPipeline.projector.threads.ts` (381, the new event handler goes in `ProjectionPipeline.projector.threads.providerModes.ts`). New logic goes into the new dot-notation files named above and a new `stores/composer/types.providerModes.store.ts`.
- Web stores: per-provider selection in the composer draft (`stores/composer/types.store.ts`, `actions.model.store.ts`, `persistence.store.ts`, `normalizers.store.ts`), with a normaliser that tolerates old drafts. `apps/web/src/components/chat/view/chat-view/chat-view-runtime.persist.ts` sends the new command.
- Shift+Tab and `/plan` / `/default` select the option tagged `interaction: "plan"` or the group default; they are disabled with a short reason when the provider has no such option.
- Mobile-web: carry `providerModeSelection` through the draft and new-thread paths; no picker is added.
- Queued prompts: include the selection in the grouping key next to Access and Mode.

Exit: selection round-trips through reload, reconnect, fork, queue release and provider switch; old threads and drafts open unchanged.

### Phase 3: Native adoption, one provider per change

Each provider is its own reviewable change, gated on its Phase 0 evidence. Order by risk, lowest first.

1. **Claude and CliProxy.** One native group from the SDK enum. Classification: `default` → grants/requires `approval-required`; `acceptEdits` → `auto-accept-edits`; `plan` → `interaction: "plan"` with its access taken from the remembered `base` option; `auto` → grants `auto-accept-edits`, requires `full-access`; `bypassPermissions` → `full-access`. `dontAsk` stays internal to the isolated path and is not listed. `apply: "in-session"` via `setPermissionMode`; this step also builds the `pendingSelection` confirm and revert mechanism described under "Failure and uncertainty", keeping the existing "refuse the turn if the SDK reports a different mode" check. `bypassPermissions` still needs `allowDangerouslySkipPermissions` at start, so entering it from a session started without it remains `restart-session`.
2. **Codex.** Two groups: Mode from `collaborationMode/list`, Permissions from `permissionProfile/list` when the running version has them, otherwise the Phase 1 seed. `apply: "next-turn"` (both are already sent on `turn/start`), which removes the restart on Access change. Options with `allowed: false` are published as unavailable.
3. **Cursor and Devin.** Native Mode group from `availableModes`, replacing alias guessing for user choice; aliases remain only in the adapter's `legacySelection` builder. `apply: "in-session"`. Today Supervised selects the native `ask` mode, so after adoption the two controls must not overlap: the Mode group alone chooses the native mode, and the bigbud Access group (decision 3) alone decides how permission prompts are answered, with two options ("Ask before actions", "Full access"). To keep derived values identical for existing threads, the Mode group also has `carriesAccess`: `ask` grants `approval-required` and the other modes grant `full-access`; "Ask before actions" grants `auto-accept-edits`. Legacy mapping: Supervised → `ask` + Ask before actions; Auto-accept edits → agent + Ask before actions; Full access → agent + Full access. Permission replies are driven by the Access group's selected option, not by the derived `runtimeMode`, so `ask` + Full access auto-approves prompts while still deriving `approval-required` for bigbud's gates. Confirm the real mode ids from Phase 0 before fixing this table. Fix the set-mode call per Phase 0 findings, adding `session/set_mode` to `effect-acp` if evidence requires it.
4. **Antigravity.** Native Mode group. The modes in `NEVER_SELECTED_MODE_IDS` become selectable only with `requiresAccess: full-access`, and bigbud's `acpPermissionPolicy` keeps deciding permission replies from the derived level.
5. **Copilot.** Native group `interactive, plan, autopilot` through `mode.get/set`; Access stays the bigbud group.
6. **OpenCode.** Native Agent group from primary agents; keep the `mode` field when reading `agent.list`; pass `agent` to `session.prompt`. Access stays the bigbud group because bigbud writes the ruleset. The `subagent` deny and protected-path rules are unchanged.
7. **Muse.** Native Permissions group from `permissionProfile/list`, with profiles other than `:ask-me` published as unavailable until each is qualified.
8. **Pi.** No change; bigbud Access group only.

Live lists are collected in the existing probe sessions and through `enrichSnapshot`, cached beside the effort cache under the state directory with a version stamp, and marked `seed`, `live` or `cache`.

### Phase 4: Follow the agent

- ACP: stop discarding `ModeChanged`; parse `config_option_update` for the mode category.
- Copilot: map `session.mode_changed`.
- Claude: read `permissionMode` from init and status messages.
- Emit a runtime event that updates the thread selection. Apply the escalation rule from "Agent-initiated changes".

### Phase 5: Cleanup

- Remove the legacy fallback rendering once all bundled clients (web, mobile-web, desktop shell) read `modeGroups`.
- Remove dead alias code paths that Phase 3 replaced.
- Update `docs/` user documentation and add a changelog entry only after the behaviour is verified working.

## Risks And Decision Gates

| Risk                                                                                    | Mitigation                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A native mode is more permissive than its tag and bypasses a peer or automation ceiling | Unknown options default to `requiresAccess: full-access`; classification tables are explicit and tested                                                                                                                                                                        |
| A native mode silently unlocks computer-use                                             | Unknown options default to `grantsAccess: approval-required`; agent-initiated raises need confirmation                                                                                                                                                                         |
| ACP agents reject the current set-mode call                                             | Phase 0 evidence; provider stays on seed until fixed                                                                                                                                                                                                                           |
| Codex list methods are experimental or absent on qualified versions                     | Version-gated; seed fallback; list failure never blocks session start                                                                                                                                                                                                          |
| Removing the restart on Access change regresses recovery guarantees                     | `apply` defaults to `restart-session`; each provider flips individually with adapter tests; ongoing-work refusal and restore-on-failure stay                                                                                                                                   |
| Mode list changes while a thread holds a now-missing option                             | Selection is re-validated at turn start; a missing option (including Phase 2 seed ids replaced in Phase 3) falls back to `selectionFromLegacy` on the thread's stored legacy values, never to the group default, so a level can never rise; an amber, factual toast reports it |
| Old clients or peers on an older build                                                  | `modeGroups` and `providerModeSelection` are optional; legacy commands and the peer wire format are unchanged                                                                                                                                                                  |
| Uncommitted work by other threads in the same adapter files                             | Confirm ownership before Phase 3; do not overwrite in-progress edits                                                                                                                                                                                                           |
| File-length limit                                                                       | Every new module is its own file; `CompactComposerControlsMenu.tsx`, adapter helpers and store files are split rather than grown past 400 lines                                                                                                                                |

Gates: Phase 3 for a provider requires its Phase 0 record. Phase 4 requires Phase 3 for that provider. Phase 5 requires all bundled clients on the new contract.

Rollback: Phases 1–2 are additive; removing the `modeGroups` stamp returns every client to the legacy menus. Migration 213 adds nullable columns and needs no down-migration. Each Phase 3 provider can be reverted to its seed entry alone.

## Testing And Validation

Focused runs only; workspace-wide checks need the user's approval. Never `bun test`.

- Contracts: decode tests for the new schemas and for payloads without the new fields.
  `bun run --cwd packages/contracts vitest run src/server/server.providerModes.test.ts`
- Pure logic: derivation (lowest grant across groups, plan tag), unknown-option defaults, `selectionFromLegacy` round-trip for all six legacy combinations per provider, plan `base` handling.
  `bun run --cwd packages/shared vitest run src/providerModes.test.ts`
- Seed drift test beside `providerSessionModelSwitch.test.ts`.
- Normaliser: valid, unknown and unavailable options; derived values written into the command.
- Decider and projector: set, confirm, revert and legacy-command cases; replay of stored events after the published groups change; migration 213 applied on a database at 212.
- Reactor: in-session, next-turn and restart paths; no restart and no epoch advance on apply-aware reuse; refusal during ongoing work; restore on failed restart; revert on failed or timed-out in-session apply; unconfirmed raise after restart.
- Fork, branch copy, delegation and queue release carry the selection; usage attribution by interaction mode is unchanged.
- Web and mobile reducers handle the new event; an older client fixture ignores it and still reads the derived fields.
- Adapter tests per provider in Phase 3 for request ordering and for the applied-mode check.
- Existing gate tests must pass unchanged: computer-use, peer narrowing, workspace isolation, scheduler admission, queued prompt policy.
- Saved defaults: `effectiveDefaultSelection` for override present, override stale, no override, and provider not listing the default level (never more permissive); settings decode with fields absent (existing installs give Full access); welcome-tour step order and skip patch; new-thread callers use the effective default; a composer change leaves settings untouched.
- Web: unit tests for the group mapper and provider-switch snapping; a browser test for the menu rendering per provider and disabled states.
  `bun run --cwd apps/web test:browser src/components/chat/common/ComposerModeGroups.browser.tsx`
- Formatting and lint with explicit paths (`oxfmt`, `oxlint`) and the package typechecks for contracts, server, web and mobile-web.
- Manual: for each adopted provider, change mode mid-thread and confirm in the provider's own log that the native mode changed; switch provider in a draft and back to confirm each keeps its own selection; open a pre-change thread and confirm its behaviour is identical.

## Acceptance Criteria

- On first launch the user is asked for agent access (Full access recommended). The answer is saved, survives app updates and restarts, and every provider's new threads start from its equivalent. Skipping the question, or an existing install, results in Full access.
- A per-provider default set in Settings is saved and used for that provider's new threads only. Other providers keep the bigbud-wide default.
- Changing access in a thread's composer affects only that thread; the next new thread still uses the saved default.
- The composer menu for each provider lists only modes that provider implements, under that provider's names, grouped as that provider models them (Claude one list; Codex Mode and Permissions).
- If a native mode change fails, the menu returns to the previous option, the user is told, and no bigbud gate was unlocked in between.
- When an agent tries to move itself to a more permissive mode, the user is asked first.
- On Claude, Full access plus Plan behaves as today and leaving Plan returns to the previous option.
- Changing a mode on Claude and Codex no longer restarts the session; on providers marked `restart-session` it behaves exactly as today.
- Selecting a full-access native option unlocks computer-use for that thread; selecting the same on a different provider's draft has no effect on the first.
- Pi and other providers without native permission levels show bigbud's Access list and behave as before.
- A peer or automation limited below full access cannot select an option whose `requiresAccess` exceeds its ceiling.
- Threads, drafts, automations and pairings created before the change load and run with identical behaviour.
- The mode list survives a server restart from cache and refreshes when the provider reports a different list.

## Plan Validity

Valid for `dev` at `78d33d825e9` with the SDK versions in the table above and Codex CLI 0.177.4 installed locally. The whole Antigravity adapter (`apps/server/src/provider/Layers/Antigravity/`) is uncommitted work owned by another thread at the time of inspection, so its line references are the least stable. Revalidate if any of these change: the provider upgrade plan lands, `effect-acp` is regenerated, the qualified Codex protocol versions change, a migration above 212 is added, or the uncommitted provider work in the tree is committed with changes to the adapter files named here.

## Handoff Notes

- Implement in order: Phase 1, Phase 2, then Phase 3 providers one at a time. Do not start Phase 3 for a provider without its Phase 0 record.
- Do not reopen the settled decisions without new evidence.
- Do not remove or rename `RuntimeMode`, `ProviderInteractionMode`, their columns, or the legacy commands.
- Keep one derivation module; do not re-implement the mapping in the web app and the server separately.
- Ask before commits, pushes, live provider calls and any workspace-wide check.

## Open Questions

None blocking. The three questions raised during planning (child threads on another provider, Shift+Tab, new-thread default) were answered by the user on 21 December 2026 and are recorded as settled decisions 5–7. The saved first-launch access default and the thread-only composer rule were settled the same day (decision 7).

Remaining unknowns are factual, not product decisions, and are owned by Phase 0.
