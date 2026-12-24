# Permission Request Card (Replace The Global Approval Dialog)

**Date:** 22 December, 2026
**Status:** Implemented (uncommitted, 22 December 2026)
**Owner:** Claude (implementer)
**Plan validity:** written against `dev` at `3cbfdb1e1ce` with unrelated uncommitted work in the tree (mobile-web, server, `MessagesTimeline.*`). Revalidate file/line references if `dev` moves before implementation.

## Summary

Provider permission requests (approvals) stop using the global modal dialog. They render as an inline chat card, the same family as the existing question card ("Permission needed" header with the same amber question icon). The question card and the permission card are both built on a new shared pending-request card abstraction. Instead of the modal, a new non-blocking "needs you" signal fires when a permission request or a question appears in a thread you are not viewing: an amber in-app toast, an OS notification when the app is in the background, and the mascot's pointing pose (which toasts already trigger). In the sidebar thread list, "Pending Approval" uses the same amber breathing icon as "Awaiting Input".

The provider protocol is unchanged: approvals still send `thread.approval.respond` with a `ProviderApprovalDecision`; questions still send `thread.user-input.respond`. Only presentation and attention signalling change.

## Related Work

- Thread discussion 2026-12-22 (this thread): the user chose option (c) "drop the global dialog, rely on sidebar and notifications, amber signs", and asked for a shared abstraction from the question tool that both tools reuse or extend.

## Problem

- `PendingApprovalCoordinator` (`apps/web/src/notifications/pendingApprovalCoordinator.tsx`, mounted at `apps/web/src/routes/__root.tsx:137`) pops a modal for the oldest pending approval across **all** visible threads. It interrupts work in unrelated threads, and on the requesting thread it duplicates the composer strip (`ChatViewComposerHeader.tsx:29-35`) and the composer action row (`ChatViewComposer.tsx:253`).
- Approvals use four unrelated presentations (modal, composer strip+actions, `FloatingPendingApprovalCard`, mobile composer). Questions use one inline card (`ChatViewPendingQuestionCard`).
- Nothing signals a newly pending approval or question in another thread except the sidebar pill. No toast or OS notification exists for either (`notifications/taskCompletion.tsx` only covers completions/updates/memory review). The "Pending Approval" pill uses the default primary colour with no icon (`Sidebar.logic.status.ts:81`, `status()` default at `:117-124`), while "Awaiting Input" has an amber breathing `BubbleChatQuestionIcon` (`SidebarThreadStatusLabel.tsx:16-31`).

## Goals

1. A shared pending-request card abstraction derived from the question card; the question card and the new permission card both use it.
2. The permission card renders inline wherever the question card renders, with a "Permission needed" header and the same amber `BubbleChatQuestionIcon`.
3. The permission card covers everything the modal and composer strip showed that matters in-thread: summary and description (`describePendingApproval`), the full requested action (`executionIntent.content ?? detail`, up to 64 KB, monospace, scrollable/collapsible), the auto-approve countdown, "N pending" count, and one-click decision buttons from `getPendingApprovalActions` (including learning-skill "Approve patch"/"Reject patch" and the optional session-approval label).
4. Sidebar thread list: "Pending Approval" shows the same amber breathing icon as "Awaiting Input" and amber colour classes.
5. New "needs you" notifications for both new approvals and new questions in other threads: amber (warning) toast with an Open action, hidden on the active thread; OS notification only when the app is hidden; deduped per request ID; skipped for approvals that auto-approve.
6. Only after 1–5 are in place and verified: delete the modal (`PendingApprovalDialog`, `PendingApprovalCoordinator` + logic + tests, root mount), the composer strip (`ComposerPendingApprovalPanel`) and composer action row (`ChatViewComposerApprovalActions`), and the floating assistant's separate `FloatingPendingApprovalCard` path.

## Non-Goals

- No server, provider adapter, or contracts changes. Approval and user-input protocols stay separate.
- No change to composer locking while an approval is pending (`isComposerApprovalState` behaviour in prompt queue, suggestions, collapse logic stays).
- No mobile-web approval redesign. Mobile changes are limited to parity: the shared `PendingApprovalHeader` (`packages/ui/src/pendingApprovalSurface.tsx`) reads "Permission needed" with the amber question icon, and the parity references use `PendingApprovalCard`.
- No approval history card in the timeline (answered questions keep `AnsweredUserInput`; approvals get none). Possible follow-up.
- No new settings keys.

## Current State

- **Question card:** `apps/web/src/components/chat/view/chat-view/PendingUserInputPanel.tsx` builds a `ChatInlineCard` (`components/chat/common/ChatInlineCard.tsx`) with header class `CARD_HEADER_CLASS_NAME`, title "Question", amber `BubbleChatQuestionIcon` (14px, `text-warning`), and nav (`PendingUserInputPanel.nav.tsx`) at `ml-auto`. Body padding `px-4 pt-3 pb-3.5`; footer button row `mt-2.5 flex justify-end`. Wrapped by `ChatViewPendingQuestionCard.tsx`.
- **Question card placements (3):** `ChatViewTimelineEndFeeds.tsx:38` (main chat, gated by `canAnswer && composerAvailable`), `ThreadComposerSurface.tsx:88` (default render, used by `AutomationsPage`/`AutomationDetailPane`), `FloatingSideChat.tsx:160` (`SidecarContent`, used by the side chat and the floating assistant window).
- **Approval data:** `PendingApproval` in `apps/web/src/logic/session/session.logic.ts:53-62`; per thread `thread.activePendingApproval` / `thread.pendingApprovals` from `chat-view-thread-derived.hooks.ts:218,310`. Respond: `runtime.turnActions.onRespondToApproval`, `runtime.turnActions.respondingRequestIds`.
- **Approval copy/actions:** `describePendingApproval` (`@bigbud/ui/pendingApprovalCopy`, re-exported by `components/chat/composer/pendingApproval.ts`), `getPendingApprovalActions` (`composer/pendingApprovalActions.logic.ts`), buttons `ComposerPendingApprovalActions.tsx`.
- **Modal-only features:** countdown (`PendingApprovalDialog.tsx:47-90`, client deadline anchored per `${requestId}:${autoApproveAfterMs}`), request source (thread/project/dir — not needed in-thread), full intent `<pre>`.
- **Floating assistant:** `FloatingAssistantShell.tsx:279` passes `renderPendingApproval` to `SidecarContent`, which replaces the composer with `FloatingPendingApprovalCard` (`FloatingSideChat.tsx:188-209`). The side chat passes no `renderPendingApproval`, so there approvals show only the compact composer's action row.
- **Notifications:** `notifications/taskCompletion.tsx` pattern: diff previous/next `threads`, skip the initial snapshot, dedupe with a bounded `Set`, `toastManager.add({ type, title, description, data: { threadId, hideOnActiveThread }, actionProps })`, OS notification via `showSystemThreadNotification` only when `document.hidden`. `toastManager.add` already announces mascot attention (`toast.manager.test.ts:14`). Toast type `"warning"` exists (`stores/remoteAccess/remoteTargetActions.reconnect.ts:50`).
- **Sidebar:** `resolveThreadStatusPill` (`components/sidebar/Sidebar.logic.status.ts:81-82`), `SidebarThreadStatusLabel.tsx` renders the icon only for "Awaiting Input".
- **Tests touching what will be deleted:** `composer/PendingApprovalDialog.intent.browser.tsx`, `notifications/pendingApprovalCoordinator.logic.test.ts`, mock in `routes/-__root.startup.browser.tsx:94-95`.

## Phases

### Phase 1: Shared pending-request card abstraction (no visible change)

1. Add `apps/web/src/components/chat/common/PendingRequestIcon.tsx`: `PendingRequestIcon({ size?, className?, breathe? })` rendering `HugeiconsIcon` `BubbleChatQuestionIcon`, `aria-hidden`, `shrink-0 text-warning`, plus `animate-breathe motion-reduce:animate-none` when `breathe`.
2. Add `apps/web/src/components/chat/common/PendingRequestCard.tsx`: `PendingRequestCard` (forwarded ref, `title: string`, `headerEnd?: ReactNode`, `aria-label`, passthrough section props incl. `data-*`, `className`, `children`) that renders `ChatInlineCard` with the question card's header class, the title, `PendingRequestIcon` (size 14), and `headerEnd` in an `ml-auto flex items-center gap-2` span. Export `PendingRequestCardBody` (the `px-4 pt-3 pb-3.5` wrapper, passthrough props) and `PendingRequestCardFooter` (`mt-2.5 flex flex-wrap justify-end gap-2`).
3. Refactor `PendingUserInputPanel.tsx` to use `PendingRequestCard` / `PendingRequestCardBody` / `PendingRequestCardFooter` with title "Question", keeping the same DOM attributes (`data-chat-cite-scope`, `data-pending-user-input-panel`, `aria-label="Question from the agent"`, `data-chat-cite-request-id`) so citation and existing browser tests keep passing.
4. Sidebar: `SidebarThreadStatusLabel.tsx` renders `PendingRequestIcon` (size 12, breathe, `SIDEBAR_COMPACT_ICON_SIZE_CLASS`) for both "Awaiting Input" and "Pending Approval"; `Sidebar.logic.status.ts:81` uses `"text-warning", "bg-warning"`.

Expected result: question card looks identical; sidebar "Pending Approval" now amber with the icon.

### Phase 2: Permission card in every chat surface (dialog still present)

1. Add `apps/web/src/components/chat/composer/useAutoApproveCountdown.ts` (pure deadline math in `useAutoApproveCountdown.logic.ts`). Inputs `requestId`, `createdAt`, `autoApproveAfterMs`. Deadline = `Date.parse(createdAt) + autoApproveAfterMs` (the request's own creation time, so opening the thread late shows the true remaining time, not a fresh countdown). Clock-skew guard: if the parsed deadline is invalid, or more than `autoApproveAfterMs` in the future relative to the client clock, fall back to a client deadline anchored on first sight, stored in a module-level bounded map keyed `${requestId}:${autoApproveAfterMs}` (≤256 entries) so remounts don't reset it. Returns `secondsRemaining | null`, updates once per second, stops at 0. At 0 the card shows "Auto-approving…" and keeps the buttons enabled until the server resolves the request (the card disappears when `approval.resolved` arrives).
2. Add `apps/web/src/components/chat/composer/PendingApprovalCard.tsx` (plus `.logic.ts` if needed for pure helpers): uses `PendingRequestCard` with title "Permission needed" (title "Skill improvement suggested" stays as the summary line for learning-skill requests, header stays "Permission needed"), `aria-label="Permission request from the agent"`, `data-pending-approval-card`, `headerEnd` = `1 of N` counter when `pendingCount > 1`. Body:
   - summary (`describePendingApproval(approval).summary`, `text-sm font-medium`) and description (`text-xs text-muted-foreground`);
   - countdown line when `autoApproveAfterMs` is set: "Auto-approves in Ns unless you respond first.";
   - requested action block when `executionIntent?.content ?? detail` exists: label "Requested action", `<pre>` monospace `text-xs`, `whitespace-pre-wrap break-words`, `max-h-48 overflow-auto`, with a "Show full request"/"Show less" toggle that lifts the max height when the content exceeds ~12 lines; otherwise "Review and approve this request to let the agent continue.";
   - footer: `ComposerPendingApprovalActions` (reused, one click per decision, disabled while `isResponding`, i.e. `runtime.turnActions.respondingRequestIds.includes(requestId)`).
   - accessibility: the card root has `role="region"` via `<section>` + `aria-label`, and a visually hidden `aria-live="polite"` line announcing "Permission needed: <summary>" when the request ID changes. No focus stealing.
3. Add `apps/web/src/components/chat/view/chat-view/ChatViewPendingRequestCards.tsx`: one wrapper `<div className={cn("min-w-0 space-y-2", className)}>` containing the permission card (from `thread.activePendingApproval`, `thread.pendingApprovals.length`, `runtime.turnActions`) followed by the existing `ChatViewPendingQuestionCard` (rendered without its own className). `data-pending-question-card` stays on the question card's own wrapper only (browser tests query it). Renders nothing when neither is pending. Takes `thread`, `interactions`, `runtime`, `className`; the caller's `className` (e.g. automations' `max-h-[50vh] overflow-y-auto`) therefore wraps both cards.
4. Replace the three `ChatViewPendingQuestionCard` call sites with `ChatViewPendingRequestCards`: `ChatViewTimelineEndFeeds.tsx:38` (add a `runtime` prop; pass it from `ChatViewChatBody.tsx:287` — that file is at 397 lines, so keep the change to one line or move props into an existing object), `ThreadComposerSurface.tsx:88` (`runtime` already in scope), and `FloatingSideChat.tsx:160` inside `CompactThreadConversation` (`context.runtime`). `CompactThreadConversation` is the shared component used both by the side chat's private `SidecarContent` wrapper and by `FloatingAssistantShell.tsx:275-283`.
5. Auto-scroll: include the approval request ID in both stick-to-bottom keys so a newly pending approval scrolls into view like a question does: `pendingQuestionKey` in `chat-view-runtime.hooks.ts:356` (e.g. rename the value to a combined `pendingRequestKey` string of `approvalRequestId|questionRequestId:questionIndex`, keeping the existing prop name if renaming would ripple) and `contentVersion` in `FloatingSideChat.tsx:93-100` (add `context.thread.activePendingApproval?.requestId`). Add an approval case next to the existing `pendingQuestionScroll` browser integration test.
6. Floating assistant: once `CompactThreadConversation` renders the permission card in its scroll area, stop passing `renderPendingApproval` from `FloatingAssistantShell.tsx:279` so the compact composer stays visible beneath the card (same as questions). The prop itself is removed in Phase 4.
7. Tests: `PendingApprovalCard.browser.tsx` (summary, counter, countdown text, full intent visible + toggle, legacy `detail`-only request, learning-skill labels, buttons call `onRespondToApproval` with the right decision, disabled while responding); port the full-intent assertions from `PendingApprovalDialog.intent.browser.tsx` (ingest `request.opened` → `derivePendingApprovals` → card shows complete intent); `useAutoApproveCountdown.logic` unit test (createdAt anchoring, late open shows reduced time, skew fallback, 0 state); sidebar status logic test for amber "Pending Approval".

Expected result: on the requesting thread the permission card is visible in-chat in all surfaces; the modal and composer strip still exist (temporarily duplicated).

### Phase 3: "Needs you" notifications

1. Add `apps/web/src/notifications/pendingRequest.logic.ts`: `collectNewPendingRequestCandidates(previousThreads, nextThreads, { notBefore })` → for visible threads (`isVisibleThread`) that exist in the previous snapshot, new approval request IDs (`derivePendingApprovals`) and new question request IDs (`derivePendingUserInputs`) not pending in the previous snapshot, and whose `createdAt` is at or after `notBefore`. Background (summary-only) threads keep approval/user-input activities from live events (`events.store.threads.runtime.ts:356-360`, `helpers.lazy.eviction.store.ts:12-19`), so live requests in other threads are detected. `notBefore` (notifier mount time minus 30 s) suppresses false positives when a thread is hydrated and `mergePendingActivities` (`mappers.lazy.store.ts:175-209`) synthesizes activities for requests that were already pending before this session. Also export `collectPendingRequestIds(threads)` (set of all currently pending approval + question request IDs) for resolution tracking. Each candidate: `{ threadId, threadTitle, requestId, kind: "approval" | "question", summary, autoApproves }`. Approvals with `autoApproveAfterMs` set are marked `autoApproves`. Plus `buildPendingRequestNotificationCopy(candidate)`: approval → title "Permission needed", body `"<thread title> · <describePendingApproval summary>"`; question → title "Question from the agent", body `"<thread title> · <first question text, trimmed to 140 chars>"`.
2. Add `apps/web/src/notifications/pendingRequestNotifications.tsx`: headless `PendingRequestNotifications` following `TaskCompletionNotifications`: skip the initial snapshot; bounded dedupe `Set` of request IDs (512); skip `autoApproves`; keep a `Map<requestId, toastId>` and, on every update, `toastManager.close(toastId)` for request IDs no longer in `collectPendingRequestIds(threads)` (resolved, cancelled, auto-approved, or answered elsewhere); `toastManager.add({ type: "warning", title, description, data: { threadId, hideOnActiveThread: true }, actionProps: { children: "Open", onClick: navigate to thread } })` — always on (parity with the modal, which had no setting); OS notification via `showSystemThreadNotification` only when `document.hidden && settings.enableSystemTaskCompletionNotifications`.
3. Mount `<PendingRequestNotifications />` in `routes/__root.tsx` next to `TaskCompletionNotifications`; add its mock to `routes/-__root.startup.browser.tsx`.
4. Tests: `pendingRequest.logic.test.ts` (new approval/question detected; already-pending not repeated; hidden/archived threads ignored; requests older than `notBefore` ignored (hydration); thread absent from previous snapshot ignored; auto-approve flagged; `collectPendingRequestIds`; copy for approval, learning-skill, question). Component test (`pendingRequestNotifications.test.tsx` or `.browser.tsx`, following the nearest existing notification test pattern) for: one toast per request, toast closed on resolution, OS notification only when `document.hidden` and the setting is on.

Expected result: a new approval or question in another thread produces an amber toast (mascot points) and, with the app hidden, an OS notification.

### Phase 4: Delete the dialog and duplicate approval surfaces (gate: Phases 1–3 green)

Gate: Phase 1–3 tests pass, typecheck passes, and the permission card is confirmed rendered at all three call sites plus the floating assistant.

1. Remove `<PendingApprovalCoordinator />` and its import from `routes/__root.tsx`; remove its mock from `routes/-__root.startup.browser.tsx`.
2. Delete `notifications/pendingApprovalCoordinator.tsx`, `notifications/pendingApprovalCoordinator.logic.ts`, `notifications/pendingApprovalCoordinator.logic.test.ts`, `components/chat/composer/PendingApprovalDialog.tsx`, `components/chat/composer/PendingApprovalDialog.intent.browser.tsx` (assertions ported in Phase 2).
3. Remove the composer strip: drop the `activePendingApproval` branch from `ChatViewComposerHeader.tsx` (plan follow-up banner stays) and delete `ComposerPendingApprovalPanel.tsx`. In `chat-view-thread-derived.hooks.ts:268-271` drop `isComposerApprovalState` from `hasComposerHeader` (keep `isComposerApprovalState` itself for composer locking) so the input loses its `withHeader` styling when no header renders; update the adjacent comment.
4. Remove the composer action row: drop `ChatViewComposerApprovalActions` from `ChatViewComposer.tsx:253` and delete `ChatViewComposerApprovalActions.tsx`.
5. Remove the `renderPendingApproval` prop and branch from `CompactThreadConversation` (`FloatingSideChat.tsx:70-85,188-209`) and `FloatingAssistantShell.tsx`; delete `floating-assistant/FloatingPendingApprovalCard.tsx`.
6. Verification search: `rg` for every removed symbol (`PendingApprovalDialog`, `PendingApprovalCoordinator`, `collectGlobalPendingApprovalCandidate`, `ComposerPendingApprovalPanel`, `ChatViewComposerApprovalActions`, `FloatingPendingApprovalCard`, `renderPendingApproval`) across `apps/web/src` must return nothing. Known references are only those listed above; fix any others found.

## Risks And Decision Gates

- **Missed approvals in other threads:** mitigated by Phase 3 shipping before Phase 4 removes the modal.
- **Main chat card visibility:** `ChatViewTimelineEndFeeds` only renders when `canAnswer && composerAvailable` — the same condition questions use; where the composer is hidden (retained history) the approval cannot be answered from that view, matching questions. Sidebar + toast still signal it.
- **Countdown accuracy:** anchored on request `createdAt`; skew fallback to a client deadline map.
- **Stale toasts:** closed when the request leaves the pending set.
- **Hydration false positives:** `notBefore` cutoff.
- **Large intents (64 KB):** `<pre>` with max height and overflow; no syntax highlighting.
- **Composer lock without visible actions in composer:** composer stays locked as today; the actions are on the card right above it.
- **File length:** all touched files must remain ≤ 400 lines (`ChatViewComposer.tsx` is at 400; Phase 4 shrinks it).
- **Concurrent uncommitted work:** do not touch `MessagesTimeline.*`, mobile-web, or server files modified by other threads.

## Testing And Validation

Focused only (full-suite runs need user approval):

- `bun run --cwd apps/web vitest run <changed *.test.ts files>`
- `bun run --cwd apps/web test:browser <changed/new *.browser.tsx files>` (needs Playwright browser; report if unavailable)
- `bun run --cwd apps/web typecheck` (package-scoped typecheck)
- `bunx oxfmt --check <explicit changed files>` and `bunx oxlint <explicit changed files>` (guard against empty file lists)
- `wc -l` on every changed/new file (≤ 400)
- `rg` checks for removed symbols after Phase 4

## Acceptance Criteria

- Question card renders as before (same header, icon, nav, attributes); existing question browser tests pass.
- Permission card renders inline in main chat, automations surfaces, side chat and the floating assistant, with header "Permission needed" and the amber question icon, the full requested action, countdown where applicable, counter, and working decision buttons.
- Sidebar "Pending Approval" shows the amber breathing icon, same as "Awaiting Input".
- A new approval or question in a thread you are not viewing shows an amber toast with Open; an OS notification fires only while the app is hidden and system notifications are enabled; auto-approving requests do not notify; no duplicate toast per request.
- The global modal, composer approval strip, composer approval action row and `FloatingPendingApprovalCard` are deleted with no remaining references.
- No server/contracts changes. Mobile changes are limited to the "Permission needed" header with the amber question icon and parity references using `PendingApprovalCard`; focused checks green.

## Implementation Notes

- Hydration false positives use a clock-free rule instead of the planned `notBefore` cutoff: requests are skipped when they first appear in the same update that moved their thread's `threadHydrationById` entry from a not-yet-loaded state to a loaded one (`collectHydratedThreads`). After an older-page load only questions are skipped, because that merge never adds approval activities. A time cutoff would have dropped live requests when the client clock runs ahead of the server.
- `FloatingPendingApprovalCard.tsx` was deleted after a follow-up request: the mobile-web parity fixture and approval presentation test now use `PendingApprovalCard` as the desktop reference. To keep parity, the shared `PendingApprovalHeader` (`packages/ui/src/pendingApprovalSurface.tsx`) now reads "Permission needed" and accepts an `icon`. Mobile passes the amber `BubbleChatQuestionIcon`.
- The notifier's behaviour lives in `createPendingRequestNotifier`, which the unit test drives directly (web unit tests have no DOM).
- Four browser cases (root startup, one question-citation navigation case, two `pendingQuestionScroll` cases) were already failing before this change and are unrelated to it.

## Follow-up: Request Toast Lifetimes And Timeout Action (22 December, 2026)

**Status:** Implemented (uncommitted, 23 December 2026). User decisions (this thread): question toasts have no lifetime; permission toasts have a lifetime (default 15 s) chosen from a preset list in Notifications settings; a second setting chooses what happens when that lifetime elapses, default "Keep waiting"; the timeout action applies only to requests that raised a toast (not when the user is already on the requesting thread).

### Evidence

- Toast policy (`apps/web/src/components/ui/toast.policy.ts:1-60`): every toast closes on its own. Warning toasts last at least 15 s (`TOAST_DURATION_MS.warning`), and shorter explicit timeouts are raised to that floor. Timed toasts pause while the stack is hovered or focused and while the window is unfocused. "Persistent" toasts (`timeout: 0`) still auto-dismiss after 15 s of visible time (`resolveVisibleAutoDismissMs`).
- Settings are client settings in `packages/contracts/src/core/settings.ts` (`ClientSettingsSchema`, e.g. `enableTaskCompletionToasts` at ~163), with UI in `apps/web/src/components/settings/NotificationsSettingsSection.tsx` and restore in `apps/web/src/components/settings/useSettingsRestore.ts`.
- `PendingRequestNotifications` is mounted in `apps/web/src/routes/__root.tsx` (next to `TaskCompletionNotifications`).

### Decisions

1. **Presets:** 15 s, 30 s, 1 min, 2 min, 5 min (default 15 s). 10 s is dropped because the shared warning floor is 15 s; changing that floor for one toast type would break the shared policy contract.
2. **Settings** (client settings, decoding defaults so existing users get them):
   - `permissionRequestToastLifetimeSeconds`: one of `15 | 30 | 60 | 120 | 300`, default `15`.
   - `permissionRequestTimeoutAction`: `"wait" | "decline" | "accept"`, default `"wait"`. UI labels: "Keep waiting", "Decline", "Approve once".
   - Both rows go in the Notifications section with reset buttons, following the existing rows.
3. **Question toasts:** no lifetime. They close when the question is answered or resolved (existing close-on-resolution) or when the user dismisses them. This needs an explicit, documented opt-out in the toast policy, e.g. `data.persistUntilClosed: true`: no store timeout and no visible-time auto-dismiss. Toasts without the flag keep the current policy.
4. **Permission toasts:** `timeout` = lifetime seconds × 1000 (≥ 15 s, so the floor is never hit). The lifetime counts like any timed toast, so it pauses while hovered, focused or while the window is unfocused. The timeout action therefore fires only after the toast has been available on screen for the full lifetime.
5. **Timeout action trigger:** fires only when the permission toast is **auto-dismissed by its timer**. It does not fire when the user closes it, when our code closes it because the request resolved, or when the user opens the requesting thread before it elapses (cancel the pending action on that navigation). It also does not fire if the request is no longer pending or a response is already in flight. With `"wait"` nothing is sent. The toast closes and the card and sidebar keep the request visible.
6. **Response path:** `thread.approval.respond` with decision `"decline"` or `"accept"`, through the same dispatch path the composer and card use. Extract a shared dispatch helper if needed rather than duplicating it. On failure, use the existing thread error path.
7. **Single owner:** only one renderer may take the timeout action. Gate it to the main window if other windows (compact chat, floating assistant) mount the same root coordinators, so a request can never get two responses.
8. **Copy:** when the action is not `"wait"`, the permission toast description states it, e.g. "<thread> · Command approval requested · Declines in 15s unless you respond". This is a static line; the toast has no live countdown.
9. **Unchanged:** auto-approving (full-access) requests still raise no toast. Mobile is not covered. In-thread cards have no timeout action.

### Steps

1. Contracts: add the two settings to `ClientSettingsSchema` with literal schemas and decoding defaults, plus exported option constants for the UI. Update contract tests if they snapshot defaults.
2. Toast policy: add the `persistUntilClosed` opt-out, document it in the policy header, and test it in `toast.policy.test.ts` and the relevant browser timer test. Add an auto-dismiss notification hook (e.g. `data.onAutoDismiss`), invoked only on timer-driven dismissal and distinct from user close and owner close. Reuse the existing dismissal bookkeeping in `toast.policyManager.ts` and `toast.autoDismiss.tsx`.
3. Notifier: question toasts use `persistUntilClosed`. Permission toasts use the lifetime timeout and the timeout-action wiring (decisions 4–8). Read settings through the existing refs. Cancel the pending action when the active thread becomes the requesting thread. Main-window gating.
4. Settings UI and restore defaults.
5. Tests: policy unit and browser tests; notifier tests covering question persistence, permission lifetime timeout value, action on auto-dismiss for decline and accept, no action for wait, user close, resolved request, or opening the thread, and a single dispatch; settings decoding defaults.

### Follow-up Implementation Notes

- Permission toasts pass `timeout: 0` with `data.dismissAfterVisibleMs` = lifetime, not `timeout` = lifetime (decision 4). They use the visible-time countdown: it pauses for a toast that arrives while the window is already unfocused (Base UI's store timer does not), and it is the only path that can tell a timeout from a user or owner close.
- A countdown that has a timeout action is also held while its toast is queued behind the three-card display limit.
- Changing the timeout action while a toast is counting down cancels that toast's action. Cancelling (also by opening the thread) removes the notice line from the toast.
- Learning-skill proposals (`learning-skill:` request IDs) are never answered on timeout; they keep waiting whatever the setting.
- Opening the thread in another window (compact chat) or in a side panel does not cancel the action; only the main window's route does.
- Shared dispatch lives in `components/chat/view/ChatView.approvalResponse.ts`; it does not send a second response while one is in flight.
- The automatic "Moved to Needs you" toast (with Undo) is skipped for a thread that has a pending approval or question, because the request toast already covers it and the move toast hid it in the stack. Moves to other states and Needs you moves without a request still toast (`lib/organizationNotifications.delivery.ts`).

## Open Questions

None. Decisions taken from the thread: option (c); shared abstraction from the question card; amber question icon for both, in chat and thread list. Defaults chosen here: in-app "needs you" toasts are always on (the modal had no setting); OS notifications reuse `enableSystemTaskCompletionNotifications`.
