# Sent Message Markdown And Composer Formatting Plan

**Date:** 25 December, 2026
**Status:** Implemented
**Owner:** implementer

## Summary

Sent messages render Markdown in the chat, as assistant replies already do. Afterwards the composer
gains list continuation and right-click formatting. The composer keeps its plain-text Markdown
source, so providers receive exactly what was typed. Notes, Kanban tasks and Markdown files opened for
editing then gain the same help, with a longer right-click menu.

## Related Work

- Bigbud note: None identified. The work comes from a direct request in the chat.
- Kanban card: None identified.

## Problem

`UserMessageBody` prints sent text literally, apart from mention and terminal chips. Someone who
types a list, a fenced block or `` `code` `` sees raw markers in the chat, while the assistant's
reply beside it is formatted. The composer also gives no help writing lists or formatting.

Notes, Kanban tasks and `.md` files hold Markdown too, and are edited as raw text with no help either.

## Goals

- Render inline code, fenced code, bold, italics, headings, lists, quotes, tables and links in sent messages.
- Keep mention chips, terminal chips, single line breaks and pasted text intact.
- Continue numbered and bulleted lists on Shift+Enter.
- Offer formatting from the composer's right-click menu without losing spelling, cut, copy or paste.
- Offer the same, plus links, quotes, checklists, code blocks, tables and images, in notes, Kanban
  tasks and Markdown files.

## Non-Goals

- A rich-text (WYSIWYG) composer, or live styling of Markdown while typing.
- Changing stored messages, copied text, or what is sent to providers.
- New dependencies.
- Adding or removing rows and columns of an existing table.
- Formatting in files that are not Markdown, or in the line-at-a-time editor for files over 256 KiB.
- Extra actions in the composer, which keeps its short menu.

## Current State

- `apps/web/src/components/chat/messages/MessagesTimeline.userMessage.tsx`: sent message body. Also
  used by `apps/mobile-web/src/components/threads/thread/MobileMessages.tsx`.
- `apps/web/src/components/common/BaseMarkdown.tsx`: shared Markdown renderer.
- `apps/web/src/logic/composer/editor-mentions.logic.ts`: splits text into mentions. A mention starts
  after whitespace and runs to the next whitespace, so Markdown must not split it.
- `apps/web/src/components/chat/common/ChatCitation.selection.ts`: quotes anchor to offsets in the
  rendered text.
- `apps/web/src/components/timelineHeight.ts`: estimates sent message height from line counts.
- `apps/web/src/components/chat/composer/ComposerPromptEditor.nodes.helpers.ts`: composer offsets
  assume one flat paragraph, which rules out real list and heading nodes.
- `apps/web/src/components/chat/view/ChatView.composerCommandHandlers.logic.ts`: Enter sends and
  Shift+Enter falls through to a line break.
- `apps/desktop/src/window/windowManager.ts`: the desktop process builds the edit menu, including
  spelling suggestions, which only it receives.
- `packages/contracts/src/server/ipc.ts`: context menus support one submenu level.
- `apps/web/src/components/notes/NotesPanel.tsx` and
  `apps/web/src/components/kanban/KanbanEditorOverlay.tsx`: plain controlled textareas.
- `apps/web/src/components/notes/NotesPanel.logic.ts`: `handleAnnotateSelection` replaces the native
  menu when text is selected, so that right-click currently offers no spelling, cut, copy or paste.
- `apps/web/src/components/files/FilePreview.editor.tsx`: edits files through `@pierre/diffs-edit`, which
  has its own undo history, selections and `applyEdits`. Files keep their original line endings.

## Phases

### Phase 1: Markdown in sent messages

1. Replace mentions and embedded terminal labels with opaque tokens before parsing, then turn the
   tokens into the existing chips. Inside code, restore the original text instead of a chip.
2. Reuse `ChatMarkdown` through one optional extension (parser plugins and components). Assistant
   rendering must not change.
3. Turn off rules that damage pasted text: HTML, backslash escapes, character references, reference
   definitions, footnotes, images, and underlined headings. Keep `__name__`, `<address>` and bare
   markers such as `#` literal, and show indented blocks as text.
4. Keep single line breaks, repeated spaces and the indentation of continued lines, including inside
   lists, quotes and inline code.
5. Fall back to the previous plain rendering above 20,000 characters, or if rendering throws. At
   40,000 characters, dense input took about 0.8 seconds in a development build.
6. Parse a message only when its content changes. Rows render about once a second during work and
   derive new terminal context arrays each time.

Exit criteria: existing sent-message, citation and height tests pass, along with new tests for each
rule above.

### Phase 2: List continuation

Depends on: nothing in Phase 1. Built.

1. Add a pure helper that takes the text and expanded cursor and returns the next text and cursor.
2. On Shift+Enter in a list item, insert the next marker (`1.` to `2.`, `-` to `-`), keeping indentation.
   On an empty item, remove the marker and end the list.
3. Do nothing inside a fenced code block, during IME composition, or with a selection. The handler
   runs after the send and suggestion-menu handlers, so it only sees an Enter that would insert a
   line break. In the Orchestra composer that includes plain Enter. An open suggestion menu with no matching item does not block it.
4. Renumber following items only when the list was already sequential.
5. Apply it to `ChatViewComposer` and `OrchestraPlayerComposer` through the shared editor. Each edit
   must be one undo step.

### Phase 3: Right-click formatting

Depends on: the Phase 2 text helper pattern. Built.

1. Add pure toggles for bold, italic, inline code, bullets, numbering and headings H1 to H6. They edit
   the Markdown source and must never split a chip.
2. On an editable right-click, the desktop process asks the renderer whether the target is a composer,
   with a short timeout. If so, it adds a formatting section and a **Heading** submenu. On timeout it
   shows today's menu.
3. Send the chosen action back over the validated menu channel and apply it to the saved selection.
4. Leave the browser version's native menu alone. Replacing it would remove spelling and paste.

### Phase 4: Longer menu and shared editing code

Depends on: Phases 2 and 3.

1. Name the shared helpers and menu channel after Markdown formatting, not the composer.
2. Let each editor say which menu it wants. The composer keeps its current menu. Document editors add:
   - Strikethrough, **Link**, and **Clear formatting**
   - **Checklist**, and **Tick** or **Untick** when the selected lines are tasks
   - **Quote** and **Code block**
   - An **Insert** submenu with a horizontal line, a starter table and an image link
3. Write the new actions as pure helpers over the Markdown source. Quote, checklist and code block
   toggle off again. The mention check stays with the composer, because these editors have no chips.
4. Block inserts go on their own lines with the blank lines Markdown needs. Link and image leave the
   placeholder address selected so it can be typed over.

### Phase 5: Notes and Kanban tasks

Depends on: Phase 4.

1. Add one hook for textareas. It continues lists on Enter and applies menu actions. Shift+Enter stays
   a plain line break.
2. Apply edits as native text input, so undo works and the existing autosave and draft state update.
3. In a note, add **Annotate selection** to the native menu instead of replacing the menu. The browser
   version and note preview keep the current behavior.

### Phase 6: Markdown files

Depends on: Phase 4.

1. In `FilePreviewEditor`, offer the menu and list continuation only for Markdown paths.
2. Apply changes through the editor's own `applyEdits`, so undo, drafts and autosave work as for typing.
3. Keep the file's line endings, and offer no formatting while several cursors are active.

Exit criteria for Phases 4 to 6: helper, textarea, notes, Kanban, file and desktop menu tests pass, and
the existing file editing and note tests still pass.

## Risks And Decision Gates

- Old messages change appearance because rendering happens at display time. Nothing stored changes.
- A quote saved from an older message containing Markdown markers may no longer highlight. The existing
  snapshot check rejects it, so it still jumps to the message and never highlights the wrong text.
- Shell comments (`# note`) at the start of a line render as headings unless fenced. This matches
  Markdown everywhere else.
- A table row with more cells than its header drops the extra cells, as Markdown tables do elsewhere.
- The desktop menu waits at most 150 ms for the composer. In Electron 40.6.0 on macOS the menu was
  ready about 1.5 ms after a right-click (20 clicks). Windows and Linux were not measured.
- Bold, italic and inline code are disabled when they would touch a mention, because a mention runs to
  the next whitespace and would absorb the marker.
- The floating compact chat keeps its own copy-only menu.
- `mod+b` toggles the sidebar, so no bold shortcut is included.
- Formatting a file edits the user's document. It changes only the affected range, and does nothing if
  the text changed while the menu was open.
- `document.execCommand` is deprecated but is the only way to edit a textarea and keep its undo history.
  Several lines go in as escaped HTML, because `insertText` took 57 seconds on a 240 KB note. The result
  is compared with the expected text, and `insertText` is used if it differs.
- `@pierre/diffs-edit` merges an insertion with typing beside it. Each action carries an extra empty edit,
  so one undo never removes typed text. Check this again when upgrading the package.
- Selecting all of a 240 KB Markdown file and formatting it took about 0.7 seconds in headless Chromium.
- The new menus were not clicked through in the packaged app, or on Windows or Linux.

Rollback for Phase 1 is to render `UserMessageMentionText` directly again. No data migration is involved.

## Testing And Validation

- Unit tests for tokenizing, and later for list and formatting helpers.
- Browser tests for sent messages, citations, `BaseMarkdown` and timeline height.
- Desktop menu tests for Phase 3: spelling, timeout fallback and rejected senders.
- Browser tests for notes, Kanban and files: undo, saved content, annotation, line endings, and that
  non-Markdown files are unaffected.
- Focused formatter, linter, file-length and package type checks. Full suites need approval.

Known browser failures that also occur with the original versions of the changed files:

- `ChatCitation.questions.navigation.browser.tsx`: "reveals and visibly highlights only the cited generic
  heading after the question is answered".
- `AnsweredUserInput.browser.tsx`: "omits the duplicate generic heading and copies the complete exchange
  from the collapsed header".
- `WorkspaceRequestStatus.browser.tsx`: "centers the logo in both dimensions of the empty files panel".

## Acceptance Criteria

- Sent messages show formatted Markdown on desktop, web and mobile.
- Existing chips open the same files as before, including beside formatting.
- Pasted HTML, paths, Python names and stack traces keep their characters.
- Copying a sent message still copies its original text.
- Assistant message rendering is unchanged.
- Phases 2 and 3 meet the behavior described above.
- Every new action works in a note, a Kanban task and a Markdown file, and one undo reverts it.
- Annotating a note selection still works, beside spelling, cut, copy and paste.
- The composer menu offers the same actions as before.

## Open Questions

- Should the browser version get a formatting control elsewhere, since its right-click menu stays native?
