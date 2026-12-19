# Pending question card at the end of the chat

Status: Implemented

## Goal

A pending agent question (provider user-input request) is shown in the main chat as a card at
the end of the timeline, in the same slot as the live subagents feed, instead of inside the
composer. The card reuses the inline HTML render card shell and uses the composer's curves.

## Agreed design (mockup v2 in thread, with the user's corrections)

- Title bar: `Needs you` badge, then the fixed label **Question**, then `1 of N` with previous and
  next arrows for multi-question requests. The agent-supplied question header (for example
  "Delegation") is **not** shown anywhere in the card.
- Body: the question text, options as full-width rows (radio dot or checkbox square, bold label,
  muted description underneath, selected row gets a primary border and light primary tint), the
  existing optional context textarea, the existing hint, and Continue/Submit answer.
- Card radius: `--card-surface-radius` (same as the composer). Inner option rows and textarea
  use `rounded-xl` (12px) so curves nest; the badge, arrows and the submit button are pills.
- Placement: inside the chat scroll area, after the live subagents feed, in the chat column.
- When answered, the card disappears and the existing answered accordion row
  (`AnsweredUserInput`) shows in the timeline, unchanged.

## Scope (as implemented)

Every chat surface shows the same Question card; the composer never shows questions.

| Surface                                            | Card placement                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------- |
| Main chat                                          | End of the timeline, after the live subagents feed (`ChatViewTimelineEndFeeds`) |
| Floating side chat and floating assistant          | After the timeline (`CompactThreadConversation`)                                |
| Automations (`ThreadComposerSurface`, no timeline) | Directly above the composer, max 50vh with scroll                               |

Unchanged: mobile web UI, contracts and server, answer submission and draft state,
`HtmlRenderFrame` look. `@bigbud/ui` presentation is unchanged
except that the shared `pendingUserInputComposerHint` gained an optional copy argument; its
default keeps the message-box wording that mobile web uses.

## Implementation

1. `common/ChatInlineCard.tsx`: card shell extracted from `HtmlRenderFrame` (same DOM/classes).
2. `PendingUserInputPanel.tsx` is card-only: `ChatInlineCard` with `--card-surface-radius`, title
   bar `Needs you` + `Question` + `PendingUserInputPanel.nav.tsx`; option rows in
   `PendingUserInputPanel.options.tsx`. The agent heading stays in the DOM with `hidden` (as in
   `UserInputQuestions.tsx`) so citation offsets match answered history.
3. `ChatViewPendingQuestionCard.tsx`: wires thread state and handlers; used by every surface.
4. Main chat gate: `ChatViewMainComposer.availability.ts` (read-only provider, disconnected
   remote) shared by the composer and the timeline card; retained history hides it too.
5. `ChatViewComposerHeader` no longer renders questions; `hasComposerHeader` no longer counts
   them. The side chat's auto-scroll also follows the card's question changes.
6. Card copy: the hint comes from the shared `pendingUserInputComposerHint` called with
   `pendingUserInputAnswerBoxHintCopy` ("answer box"/"submit" instead of "message box"/"send");
   the answer box placeholder is "Type your answer", "Add context (optional)" or "Pick an
   option, or type an answer instead".
7. Citation focus on a pending question scrolls the card into view with an instant
   `scrollIntoView({ block: "nearest" })`; smooth scrolling is avoided because TanStack Virtual
   measurement corrections cancel it.
8. Main chat stick-to-bottom also keys on the pending `requestId:questionIndex`
   (`pendingQuestionKey`), so a new card or the next question keeps a reader at the bottom
   without pulling a scrolled-up reader down.
9. Composer while a question is pending: it only queues chat ("Write a chat message to queue"),
   keeps unrelated annotations visible, and `composerFooterHasWideActions` no longer counts
   pending questions. It may collapse while a question is pending (user decision): the question
   no longer keeps it open, and a turn that only waits for the answer does not count as active
   (`isComposerTurnActiveForCollapse`); background work, approvals, plan follow-ups, drafts and
   queued messages still keep it expanded.

## Acceptance criteria

1. Pending questions render as the card on every surface listed above, never in the composer.
2. Title bar shows `Needs you` and `Question`; the agent's heading is not visible.
3. Options, multi-question navigation, context text, Continue and Submit answer behave as before.
4. Card radius `--card-surface-radius`; option rows and textarea `rounded-xl`; pill controls.
5. `HtmlRenderFrame` renders the same DOM and classes as before.
6. No main chat card when the composer is unavailable.

## Validation

- Focused: `oxfmt --check` and `oxlint` on changed files, 400-line check on changed files,
  `bun run --cwd apps/web typecheck`.
- Unit tests (focused Vitest): `PendingUserInputPanel.logic.test.ts`, `HtmlRenderFrame.test.tsx`,
  `ChatViewChatBody.legacy.test.tsx`, `sideChat.actions.test.ts`, and
  `packages/ui/src/pendingUserInputPresentation.test.ts` (default and answer-box hint copy).
- Mobile web: `bun run --cwd apps/mobile-web typecheck` and
  `MobileComposerPendingUserInput.presentation.test.tsx` (desktop card uses answer-box copy,
  mobile keeps message-box copy); the parity fixture no longer passes the removed `compact`.
- Browser tests: `PendingUserInputPanel.card.browser.tsx` (title bar, hidden heading, radius
  class without `rounded-lg`, full answer flow), `PendingUserInputPanel.browser.tsx`,
  `ChatCitation.questions.browser.tsx`, `ChatView.browser/citations.integration-test.browser.tsx`
  (citation jump brings the card into view), `ChatView.browser/layout.integration-test.browser.tsx`,
  `ChatView.browser/pendingQuestionScroll.integration-test.browser.tsx` (stays at bottom when the
  card appears or advances; a scrolled-up reader is not pulled down),
  `ChatView.browser/threadComposerSurface.integration-test.browser.tsx` (automations surface puts
  the card above the composer), `HtmlRenderFrame.browser.tsx`, and the side chat tests
  `FloatingSideChat.layout.browser.tsx`, `FloatingSideChat.stacking.browser.tsx` and
  `sideChat.scroll.hooks.browser.tsx`.
- Review pass against this plan, then code-consistency fixes.
