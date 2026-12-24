# Child threads follow their parent's access

- **Status:** In progress. Server steps 2–6 and 8 are implemented, uncommitted, and pass the focused server checks (2026-12-22). Step 7 (web) is in progress separately. The manual checks in section 6 have not been run.
- **Implementation notes (server):**
  - Client command schemas don't take `accessSource`. The decider derives it from the command ID: the `server:access-sync:` prefix means `"parent"`.
  - **Follow parent** emits a flag-only `thread.runtime-mode-set` (the child's current level, `accessSource: "parent"`). The reactor then syncs it through the normal mode-command path.
  - A child with a running turn or a pending selection waits and is synced once it is idle. The reconcile records its progress in `thread_access_follow_reconcile`.
  - Sync rows use the activity kinds `thread.access.synced` and `thread.access.sync-failed`.
  - `ThreadSummary` also carries `parentThread` and `accessFollowsParent`.
- **Review round 1 fixes (2026-12-22):**
  - **Turns never move a following child's access.** Modes carried by `thread.turn.start`, a queued prompt or a **Send now** release aren't an explicit Access change, so the server applies the child's own access to them (`threadAccess.turn.ts`). A turn never runs above a live parent that lowered its access while the child was busy (the sync is still waiting). A lower level that the turn asked for is kept for that turn only. Release settings keep the thread's access and apply only Chat/Plan and non-access entries. They never stamp `accessSource`.
  - **Composer drafts only carry access you chose.** A draft made while a turn runs pins the access only when the change alters access. A Plan toggle doesn't pin it. An unpinned draft is rebased onto the server's current access whenever that changes. The pin is cleared once a send has applied it and when you choose **Follow parent**.
  - **Limitation:** a level you choose in the composer while a following child is busy doesn't apply to prompts queued in that time. They run at the child's followed access, or lower. Your level applies, and unlinks the child, on the next direct send. The draft fix is in the web app, and the server rules apply to every client. Mobile **Follow parent** is still to do.
  - **Reconcile** reads each child's mode history once and counts a user-issued change only when it changed the access the child had before it. A Plan toggle or a non-access change keeps the child following.
  - **Restarts:** every start re-syncs live, following children whose level differs from their live parent's. This covers busy children that were waiting when the server stopped. Native options that differ at the same level are left to the parent's next change.
  - A sync refused because a turn or a mode request began after the busy check waits instead of warning. A parent mode change that leaves its access alone, such as a Plan toggle, syncs nothing.
  - Shared helpers live in `@bigbud/shared/threadAccess`: `accessFollowsParentFor`, `isLiveThread`, `accessSelectionChanged` and `withAccessEntriesOf`. Creation and sync both copy the parent's confirmed selection, never a pending one.
- **Review round 2 fixes (2026-12-22):**
  - **Turns after a restart:** before a turn start, a message submit, a queue flush, a recovered prompt or a delegation model choice, the engine also loads the followed parent (`OrchestrationEngine.prepareCommandState.ts`). The startup read model leaves idle parents out, so a held prompt released with **Send now** used to run at the level it was queued with. If the parent still can't be loaded, the turn runs at the child's own access at most. A deleted parent has no followers.
  - **Reconcile and live syncs:** until the reconcile finishes, a parent's change never syncs a child the reconcile hasn't classified yet (`ChildAccessSyncReactor.gate.ts`). The reconcile handles one child at a time, in thread ID order, under a lock it shares with the event handler. The gate is closed before the reactor handles its first event. A child stamped before the reconcile reaches it keeps its flag, and is still synced if it follows. Progress stays resumable. If the reconcile stops, children it hasn't reached wait for the next start.
  - **Refusals on restart:** sync notices record the parent's level. The startup re-sync skips a child whose latest access notice already refused the parent's current level at the child's current level, so a provider that can't follow is warned once, not on every start.
  - **Composer:** a following child whose draft pins another level shows "Applies on your next send" under "Follows parent".
  - **Migration import order:** `Migration0215` stays directly before `Migration0214`. The 194–214 imports are listed newest first, and 213 and 214 were added the same way.
- **Created:** 2026-12-22 CET
- **Last modified:** 2026-12-22 CET (review round 2 fixes)
- **Project root:** `/Users/youpele/DevWorld/bigbud`
- **Inspected:** branch `dev` at `4eb19d70b16` (after the project drag-and-drop commits)
- **Related:**
  - `/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-21-provider-native-modes-plan.md`, settled decision 5: "a forked or delegated child gets the option equivalent to the parent's level, also on a different provider". This plan extends that rule from "copied at creation" to "kept in sync".
  - `/Users/youpele/DevWorld/bigbud/docs/plans/2026-10-15-create-thread-model-choice-plan.md`, for how a child chooses its provider.

## 1. Goal and decisions

**User decisions (2026-12-22):**

1. A child thread's **access** always follows its parent by default. When the parent's access changes, the change reaches its children, and their children in turn.
2. You can still change a child's access by hand. That child then keeps your choice and stops following, until you choose **Follow parent**.
3. This applies to children that already exist, not only to new ones.
4. Only access follows. **Chat/Plan mode does not.**
5. A new child's Chat/Plan mode starts at **the provider's default**: Chat, plus the `isDefault` option of any provider mode group that doesn't carry access. Today it copies the parent's mode instead.

**Done when:**

- Changing a parent's access updates every following child. This covers bigbud's Access menu and any provider-native group with `carriesAccess`.
  - **Same provider:** the child gets the parent's options for groups that carry access.
  - **Different provider:** the child gets the equivalent level from `selectionFromLegacy(childGroups, parentRuntimeMode, child.interactionMode)`.
  - The child's own Chat/Plan state is always kept.
- A child you've changed by hand doesn't follow. Its access menu says so and offers **Follow parent**, which re-links it and syncs straight away.
- After the update ships, existing children that were never changed by hand follow their parent, and their access is synced once.
- Threads made by `create_thread` (delegated, fallback and dropped-project threads) start with the parent's access and the provider's default Chat/Plan mode, both in `thread.create` and in the first `thread.turn.start`.
- A sync never interrupts a running turn. It uses the existing apply rules: native switch, next turn, or resume-restart.

## 2. What exists today

- **Creation:** a delegated child copies the parent's `runtimeMode` and `interactionMode`, plus its `providerModeSelection` when both use the same provider (`/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration-tools/ThreadOrchestrationTools.createThread.ts:274-279`). Its first turn carries the same modes (`/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration-tools/ThreadOrchestrationTools.createThread.modelChoice.ts:174-175`).
- **No live link:** nothing reacts when the parent's mode changes later. No agent tool changes another thread's mode.
- **Events:** `thread.runtime-mode-set` (`ThreadRuntimeModeSetPayload`, `/Users/youpele/DevWorld/bigbud/packages/contracts/src/orchestration/orchestration.events.thread.ts:161`) and `thread.provider-modes-set` (`ThreadProviderModesSetPayload`, `/Users/youpele/DevWorld/bigbud/packages/contracts/src/orchestration/orchestration.events.providerModes.ts`). The internal server command `thread.provider-modes.set` carries `selection` and `runtimeMode` (`orchestration.commands.providerModes.ts`).
- **Mode helpers:** `/Users/youpele/DevWorld/bigbud/packages/shared/src/providerModes.ts` has `selectionFromLegacy`, `defaultModeOption`, `deriveProviderModes`, `providerModeSelectionsEqual` and `newThreadProviderModes`. Server usage: `apps/server/src/orchestration/providerModeCommand.ts`, `Normalizer.providerModes.ts`.
- **Parent link:** `projection_threads.parent_thread_id` (migration 020). The latest migration is 214.
- **Who issued a command:** `commandId` prefixes `server:` and `provider:` mark non-user commands (`ThreadCoordinationConfirmation.trust.ts:14-15`).
- **File sizes:** contracts files are near the limit: `orchestration.events.ts` 399, `orchestration.commands.client.ts` 383, `orchestration.thread.ts` 377. Split by dot-notation where needed.
- **Concurrent work:** another session has uncommitted changes in `apps/web/src/components/chat/common/CompactComposerControlsMenu*`. **Don't edit those files.** Put the UI next to the mode groups (`ComposerModeGroups*`) or in a new component.

## 3. Scope

**In scope**

- Access only: bigbud's `runtimeMode` and the provider-native groups with `carriesAccess`.
- Every child linked by `parent_thread_id` on the same backend, cascading through grandchildren.
- Existing children.
- The new default Chat/Plan mode for `create_thread` children.

**Out of scope**

- Chat/Plan following.
- Forks and branch copies' Chat/Plan carry, which is unchanged.
- Children on other machines (peer dispatch). Peer permission ceilings stay unchanged.
- Agent tools that change modes. This remains user-only.

**Unchanged**

- Every safety gate. If a gate refuses the child's new level, the child keeps its level and gets a warning activity.
- Only the parent's **confirmed** selection propagates, never a `pendingSelection`.

## 4. Design

1. **Projected flag:** `OrchestrationThread.accessFollowsParent: boolean`. It decodes as `true` when absent and is projected to `projection_threads.access_follows_parent INTEGER NOT NULL DEFAULT 1` (migration 215). It's only meaningful when the thread has a parent.
2. **Who changed the access:** add an optional `accessSource: "user" | "parent"` to `ThreadRuntimeModeSetPayload` and `ThreadProviderModesSetPayload`. No new event type.
   - The projector sets `accessFollowsParent = false` on `"user"` and `true` on `"parent"`, and leaves it alone when the field is absent (older events).
   - The decider stamps `"user"` only for a user-issued `thread.runtime-mode.set` or `thread.provider-modes.set` on a thread that has a parent, and only when the access level or an access-carrying group actually changes.
   - Modes carried by `thread.turn.start` and other non-explicit paths never stamp `"user"`.
   - Server sync commands stamp `"parent"`. Internal commands take an optional `accessSource` field; client command schemas don't accept it.
3. **Follow parent again:** a new client command `thread.access.follow-parent { commandId, threadId, createdAt }`.
   - The decider rejects it if the thread has no live parent.
   - Otherwise it emits the access event matching the parent's current access, with `accessSource: "parent"`. It always emits, even when the access is already equal, so the flag flips back.
4. **Shared mapping:** a server helper `childAccessSelection(parent, child, childGroups)` returns `{ runtimeMode, selection }`.
   - **Same provider:** take the parent's entries for groups that carry access, and keep the child's other entries. For Claude-style plan entries, keep the child's plan option and set `base` to the parent's option.
   - **Different provider:** `selectionFromLegacy(childGroups, parent.runtimeMode, child.interactionMode)`.
   - **Without groups:** `runtimeMode` only.
   - Both creation and sync use it.
5. **`ChildAccessSyncReactor`** in `apps/server/src/orchestration/Layers/`, using the existing reactor pattern.
   - **Trigger:** a confirmed access change on any thread (`thread.runtime-mode-set`, or `thread.provider-modes-set` with no pending selection).
   - **Children:** the live children (`parent_thread_id` = that thread, not deleted or being deleted) with `accessFollowsParent`.
   - **Dispatch:** for each child whose access differs, dispatch the server command with a deterministic `server:access-sync:<eventId>:<childId>` ID and `accessSource: "parent"`.
   - **Cascade:** a child's own sync event triggers its children.
   - **Cycles:** a depth limit of 32 and a visited set per root event.
   - **Refusals:** if a gate or the decider refuses, the reactor appends a warning activity on the child and the child keeps its access.
6. **Existing children:** a startup reconcile, durably marked as done (one row in an existing key-value or migration-state table, or a migration-recorded marker), so it runs once.
   - **Marking:** for every live child, the child is marked "set by you" (`accessSource: "user"`) when its events include a user-issued `thread.runtime-mode-set` / `thread.provider-modes-set` (command ID not `server:`/`provider:`) whose command ID is **not** shared with that thread's `thread.turn-start-requested` or `thread.message-sent` events. Otherwise it's marked following and synced to its parent.
   - **Size:** run it in batches of at most 200 threads, resumable, because state databases can be very large.
7. **Creation default:** `ThreadOrchestrationTools.createThread.ts` and `.modelChoice.ts`:
   - The child's `interactionMode` is `DEFAULT_PROVIDER_INTERACTION_MODE`.
   - Its `providerModeSelection` comes from `childAccessSelection`, with non-access groups set to their `defaultModeOption`.
   - The first turn sends the same values.
   - `accessFollowsParent` starts as `true`.
8. **UI:** next to the access group in the composer's mode menu (`ComposerModeGroups*` or a new component, not `CompactComposerControlsMenu*`). This only shows on threads with a parent:
   - "Follows parent" (muted `text-xs`) when following;
   - "Set by you" plus a **Follow parent** item, which sends the new command, when not.
   - Sync changes appear as an info activity on the child ("Access changed to <level> to match the parent").

## 5. Steps (in order)

1. **Contracts:** the `accessFollowsParent` field, the `accessSource` payload field, the internal command field, and the client command. Done by the coordinator.
2. **Persistence and projector:** migration 215 registered in `Migrations.ts`, projection read and write, projector handling, and tests decoding older events.
3. **Decider:** stamp `accessSource`, and handle `thread.access.follow-parent`.
4. **`childAccessSelection`** helper, plus the new creation defaults.
5. **`ChildAccessSyncReactor`,** wired into the server layer with the other reactors.
6. **Reconcile** for existing children.
7. **Web:** the labels, **Follow parent**, and the store/event handling for the new field.
8. **Docs:** in the provider-native modes plan, decision 5 points here.

## 6. Validation

Use focused commands only. Never run `bun test`, and unset `ELECTRON_RUN_AS_NODE`/`BIGBUD_*` before running tests.

**Server tests:**

- Same-provider and cross-provider sync.
- A manual override stops following.
- **Follow parent** re-syncs.
- Grandchildren cascade.
- A cycle doesn't loop.
- Replaying the events doesn't sync twice.
- A deleting child is skipped.
- A gate refusal leaves the child unchanged with a notice.
- A running turn isn't interrupted.
- A turn-start mode doesn't unlink a child.
- The reconcile marks existing children correctly and syncs them once.

**Other checks:**

- Web unit and browser tests for the menu states and the **Follow parent** action.
- Typechecks for contracts, server, web and mobile-web.
- oxfmt/oxlint on an explicit list of changed files.
- The 400-line limit.

**Manual:**

1. Raise a parent to Full access and watch its local and cross-project children follow.
2. Change one child by hand, raise the parent again, and confirm that child stays put.
3. Click **Follow parent** and confirm it syncs.

## 7. Risks

- **Silent escalation:** raising a parent raises every following child, including ones in other projects. This is intended. The activity row on each child keeps it visible.
- **Large installs:** the reconcile has to scan event history. Batch it and record progress so a restart resumes rather than starts over.
- **Overlap with the provider-native modes work:** Phases 3–5 of that plan are still landing. Rebase onto them and use its selection types.

## 8. Rollback

The change is additive. Disabling the reactor stops syncing; flags and events stay valid.

## 9. Open questions

None. Chat/Plan was settled on 2026-12-22: access only follows, and new children start at the provider's default Chat/Plan mode.
