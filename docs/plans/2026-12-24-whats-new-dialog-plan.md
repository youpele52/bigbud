# "What's new in bigbud" dialog after an update

**Date:** 24 December, 2026
**Status:** Implemented on `dev`. Two code review rounds are complete with no open findings. Manual and packaged-app checks are still unrecorded; see [Implementation record](#implementation-record).
**Owner:** planner agent, for bigbud web and desktop
**Created:** 2026-12-24 13:30 CET (+0100)
**Last modified:** 2026-12-24 14:25 CET (+0100)
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected branch and commit:** `dev` at `f7fe75d79b9`, with 32 uncommitted paths from other threads. See [Plan validity](#plan-validity).

## Summary

After bigbud is updated, a dialog titled **What's new in bigbud** opens once. It lists the short "What's new?" highlights. Each one expands to show its full section. The rest of the release's notes sit below, collapsed. **Got it** closes the dialog, and **Help → What's new?** opens it again.

If you have no name saved, the dialog also asks once what bigbud should call you.

The release notes come only from `/Users/youpele/DevWorld/bigbud/docs/CHANGELOG.md`. The web build extracts the small part it needs, so the dialog works offline. First release: **v0.5.0**.

## Related Work

- bigbud note and Kanban card: None identified. The request came from the bigbud thread "Add v0.5.0 changelog entry".
- Reference design (another app, for layout only): `/Users/youpele/.bigbud/userdata/attachments/cd4c4297-e6d7-48f9-9fe8-377d855e5087-12941a03-7c84-4015-aa4f-a69fb0a6ed18.png`.
- [Welcome tour plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-11-20-welcome-tour-plan.md): the first-launch dialog this one must not collide with.

## Problem

bigbud updates without telling people what changed. The notes are on the website, behind Help or Settings → About. No code records which version a person last ran, so the app cannot tell that it was updated.

## Goals

- **G1.** An existing user sees the dialog once after updating to a release that has its own changelog entry.
- **G2.** Restarts, further windows and browser tabs do not show it again after it is closed.
- **G3.** Brand-new users see the welcome tour, never this dialog, for the version they installed.
- **G4.** It never covers startup, a connection problem, the welcome tour, a database rebuild or another open dialog.
- **G5.** It works offline, and the full changelog (285 KB) is not bundled.
- **G6.** A malformed changelog fails the build or a test with a clear message. It never produces a broken dialog.
- **G7.** Help → What's new? opens it at any time.
- **G8.** Existing users with no name saved are asked for one, once, inside this dialog. They can ignore it.

## Non-Goals

- An amber "after the update" box or a new changelog section for it. **The user dropped this.** The Copilot instructions are already in the v0.5.0 notes.
- Fetching notes from the network, showing notes for every skipped version, or syncing the seen state between devices.
- The mobile web app, the compact chat window and the mascot window.
- Changes to the changelog text, the marketing site's rendering, the updater or Settings → About.
- A setting to turn the dialog off.
- A separate name dialog, reopening the welcome tour for existing users, or any change to the tour's own name step.

## Decisions

### Settled by the user

- The title is exactly **What's new in bigbud**.
- It shows once per new version, not on every restart.
- `/Users/youpele/DevWorld/bigbud/docs/CHANGELOG.md` is the only source, extracted at build time from "What's new?" and the latest release.
- v0.5.0 is the first release with it, so v0.5.0 waits for this work.
- No amber box.
- A name card inside this dialog for people with no name saved, shown once. New users are already asked in the welcome tour. The user approved this on 24 December 2026.
- Independent review of this plan: one round, then a second and third at the user's request.

### Assumptions (proposed defaults, not individually confirmed)

| #   | Assumption                                                                                                                                    | Basis                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | The subtitle reads "Updated from 0.4.3 to 0.5.0 · 24 December, 2026".                                                                         | Proposed to the user, no objection.                                                                                                         |
| A2  | Highlights come first and expand in place. The release's other sections follow, collapsed.                                                    | Proposed. Expanding in place meets "opens its full section inside the dialog" without a second screen, Back button or lost scroll position. |
| A3  | The footer has **Full changelog** and **Got it**. Help → What's new? opens the dialog.                                                        | Proposed.                                                                                                                                   |
| A4  | "Once per new version" means once per **changelog release**. Moving from `0.5.0-beta.1` to `0.5.0-beta.2` does not show the same notes again. | Otherwise nightly users would see the same dialog with every build.                                                                         |
| A5  | Closing it in any way counts as seen. Quitting while it is open does not.                                                                     | Someone who quit may not have read it.                                                                                                      |
| A6  | If the previous version is unknown, the subtitle reads "Updated to 0.5.0 · date".                                                             | v0.4.3 stores no version, so everyone updating to v0.5.0 sees this form.                                                                    |

## Current State

### Version and builds

- `/Users/youpele/DevWorld/bigbud/apps/web/vite.config.ts` defines `APP_VERSION` from the version in `/Users/youpele/DevWorld/bigbud/apps/web/package.json`. `/Users/youpele/DevWorld/bigbud/apps/web/src/config/branding/branding.config.ts` exports it.
- The checked-in version is `0.1.613`. The release workflow runs `/Users/youpele/DevWorld/bigbud/scripts/update-release-package-versions.ts` before building, so released apps carry the real version. **A local package made with only `--build-version` still reports `0.1.613` in the web app.**
- `/Users/youpele/DevWorld/bigbud/packages/shared/src/releaseChannel.ts` already has `resolveReleaseVersion` and `compareReleaseVersions`. Reuse them.
- `@bigbud/web#build` has no declared inputs in `/Users/youpele/DevWorld/bigbud/turbo.json` or `/Users/youpele/DevWorld/bigbud/apps/web/turbo.jsonc`. By default Turbo hashes files in the package, so a changelog edit alone could reuse a stale web build.

### Changelog

- `## What's new?` holds bullets in the form `- **[Title](#anchor):** Summary`. Releases follow as `## v0.5.0 (24 December, 2026)` with `###` sections.
- All five current highlights link to v0.5.0 sections. The v0.5.0 block is about 14 KB and has no links, images, HTML or code.
- One old heading covers a range: `## v0.1.615 to v0.1.617 (…)`. Older releases also contain some HTML. Some section titles repeat across releases.
- The website numbers repeated anchors across the whole file (`-2`, `-3`) in `renderHeading`, `/Users/youpele/DevWorld/bigbud/apps/marketing/src/components/shared/markdown-renderer/MarkdownRenderer.render.ts:324`.
- `parseChangelogReleases` in `/Users/youpele/DevWorld/bigbud/apps/marketing/src/lib/changelogSeo.ts` returns only versions, dates and section titles. It has no section bodies, highlights, anchors or validation.
- The marketing package has no `@bigbud/*` dependency.

### Startup and storage

- `/Users/youpele/DevWorld/bigbud/apps/web/src/routes/__root.tsx:165` mounts `WelcomeTourDialog` inside `WebSocketConnectionSurface`, only in the main window role. The mascot and compact chat roots return earlier.
- `resolveFirstLaunchTourMode` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/welcome-tour/WelcomeTourDialog.firstLaunch.ts:17`) waits for `bootstrapComplete` and server config, then opens after 800 ms.
- An existing user has `hasSeenFileAccessPrompt` or `hasSeenWelcomeTour` set. The first flag dates from May 2026.
- Client settings are one `localStorage` object. Each update rewrites the whole object from React state, and Restore defaults resets it. An older app version also drops fields it does not know. A last-seen version should not live there.
- The packaged desktop app loads from a fixed custom scheme, so its `localStorage` survives updates. Each release channel has its own data folder.
- No registry of open dialogs exists. Overlays can be recognised in the page, but not by one shared marker:
  - `dialog-popup` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/dialog.tsx:80`), `alert-dialog-popup` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/alert-dialog.tsx:66`), `command-dialog-popup` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/command.tsx:77`) and `sheet-popup` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/sheet.tsx:99`).
  - The mobile sidebar replaces the sheet's marker with `data-slot="sidebar"` and `data-mobile="true"` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/sidebar.tsx:104`). The desktop sidebar also uses `data-slot="sidebar"`.
  - The expanded image has no `data-slot`, only `role="dialog"` and `aria-modal="true"` (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/chat/common/ExpandedImageOverlay.tsx:22`).
- The database rebuild state starts as `null` until its first read, so "not known yet" can look like "not running" (`/Users/youpele/DevWorld/bigbud/apps/web/src/components/settings/DatabaseCompaction.runState.ts`).

### Greeting name

- `greetingName` is a server setting (`/Users/youpele/DevWorld/bigbud/packages/contracts/src/core/settings.ts:286`), shared across the bigbud instance. It is empty by default.
- `useGreetingNameDraft` in `/Users/youpele/DevWorld/bigbud/apps/web/src/components/settings/GeneralSettingsGreetingName.hooks.ts` holds the draft, saves it, joins duplicate saves and shows an error toast on failure.
- The welcome tour asks for the name first. Skipping the tour still saves a typed name.
- The tour arrived in v0.4.0. People who had already answered the File Access question never saw it, so they may not know the name setting exists.
- The tour's name field, including its Enter and IME handling, is `WelcomeTourNameStep` in `/Users/youpele/DevWorld/bigbud/apps/web/src/components/welcome-tour/WelcomeTourDialog.steps.tsx`.

### UI

- `/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/dialog.tsx` already provides the blurred backdrop, an opaque surface for translucent themes, a 75% height limit, a scrolling panel with faded edges, and a bottom sheet on small screens.
- `CollapsibleRowTrigger` in `/Users/youpele/DevWorld/bigbud/apps/web/src/components/ui/collapsible.tsx` is the existing expand/collapse row.
- `BaseMarkdown` turns inline code into file links and brings in chat features. Those are wrong for release notes.
- `openLinkFromClick` may open bigbud's own browser panel, and from Settings it navigates to the chat layout. The dialog must close first or it would cover the page.

## Design

### Where the seen state lives

A new `localStorage` key, `bigbud:whats-new:v1`, separate from client settings and not scoped to a backend:

```ts
{
  lastVersion: string;
  seenNotesVersion: string | null;
  nameAsked: boolean;
}
```

`lastVersion` supplies "Updated from". `seenNotesVersion` is the changelog release already seen. Both are needed: a beta may be built before its changelog entry exists. `nameAsked` records that the name card has had its one chance.

| Situation                        | Behaviour                                                                                                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop                          | Stored in the app's own data, per release channel.                                                                                                                                       |
| Browser client                   | Stored per browser and address. It uses the version of the web app that was served. A new browser gets the welcome tour, as today.                                                       |
| Several windows or tabs          | Storage is re-read just before opening. Closing the dialog in one also closes it in others where it opened by itself, through the `storage` event. A dialog opened from Help stays open. |
| Window bound to a remote backend | Never opens by itself (`isBoundBackendWindow()`). Help still works. The remote backend's version is irrelevant.                                                                          |

A server setting was rejected. The notes describe the app being used, not the backend, and it would need a contract change and conflict handling across clients.

### When it opens

`resolveWhatsNewStart` is a pure function. It checks these rules in order; the first match wins. "Same release" compares the version without its beta, preview or nightly suffix.

| #   | Condition                                                 | Show?   | Record written                                      |
| --- | --------------------------------------------------------- | ------- | --------------------------------------------------- |
| 1   | Dev build, or the version cannot be parsed                | No      | None                                                |
| 2   | Notes failed to load                                      | No      | None; retried at next start                         |
| 3   | Current version is older than `lastVersion` (downgrade)   | No      | None, so upgrading again stays quiet                |
| 4   | The changelog's latest release is not the current release | No      | `lastVersion` = current; `seenNotesVersion` kept    |
| 5   | No record, and a new user                                 | No      | Current version, these notes seen                   |
| 6   | `seenNotesVersion` is these notes                         | No      | `lastVersion` = current, if changed                 |
| 7   | Anything else                                             | **Yes** | Only when closed: current version, these notes seen |

- **First release with this feature:** no record plus either tour flag means an existing user (rule 7). No record and neither flag means a new user (rule 5).
- **When records are written:** rules 4–6 write as soon as the server config and notes have loaded, without waiting for the tour or any other opening condition. Only rule 7 waits its turn. Otherwise a new user who finished the tour and quit would look like an existing user at the next start.
- Read the flags once per page load and keep them outside the component, so finishing the tour or remounting cannot turn a new user into an existing one.
- `nameAsked` starts as `false`, and the quiet records in rules 4–6 keep its value. Phases 2 and 3 also only keep it. From Phase 4, closing any dialog that opened after an update sets it to `true`, whether or not the card was needed. This way a test build made between the phases cannot use up the offer.
- **One write helper** makes every change to the record, quiet or on closing. It re-reads storage immediately before writing, never lowers `lastVersion`, never replaces the seen notes with an older release's, and never changes `nameAsked` from `true` to `false`. If an old tab is closed after a newer version has written its record, the version fields stay as they are but `nameAsked: true` is still saved.
- A window bound to a remote backend writes nothing by itself.
- Restore defaults clears both flags. If someone does that before their first update with this feature, they get the welcome tour instead. This is accepted.
- **Skipped versions:** going from 0.4.3 to 0.6.0 shows the 0.6.0 notes and the current highlights. Full changelog covers the rest.
- A record that cannot be read, or whose versions `resolveReleaseVersion` rejects, counts as missing. If storage cannot be written, an in-memory flag prevents a repeat in that session.

### Waiting its turn

Open 800 ms after all of these are true, and check again when the timer fires:

- Bootstrap is complete, server config is loaded, and the WebSocket UI state is `connected`.
- `resolveFirstLaunchTourMode` returns `null`, and the welcome tour is closed.
- The database rebuild status is known, or reported as unavailable, and no rebuild is running (`useDatabaseCompactionRunState`).
- The page is visible.
- No overlay is in the document. Keep these selectors in one constant: the four popup `data-slot` values, `[data-slot="sidebar"][data-mobile="true"]` and `[role="dialog"][aria-modal="true"]`. Do not match the plain sidebar slot.

If only an overlay blocks it, check again every second while waiting. Stop all timers once it opens, is ruled out or unmounts. If the connection surface replaces the app while the dialog is open, the store keeps it open and it returns with the app, as the welcome tour does. When the coordinator mounts again, it re-reads the record, so a close in another window is not missed.

### Name card

- **When:** only in a dialog that opened after an update, when `greetingName` is empty and `nameAsked` is `false`. Decide whether to make the offer once, as the dialog opens, and keep that in the store. The card never appears in a dialog opened from Help.
- **What it shows while the offer is active:**

  | State                                                        | Card                                          |
  | ------------------------------------------------------------ | --------------------------------------------- |
  | No name saved, or this window has an unsaved edit            | The field and **Save**                        |
  | This window has just saved a non-blank name                  | The confirmation                              |
  | A name arrives from another client and there is no edit here | Nothing; the card goes away without a message |

  If a name arrives while someone is typing, their text stays and wins when it is saved, as in the tour.

- **Where:** at the top of the scrolling area, above the highlights.
- **Copy:** title "What should bigbud call you?" (the existing `GREETING_NAME_TITLE`); text "Get greeted by name in new chats. Your name is never sent to AI providers."; a field with the placeholder "Name or nickname"; and a **Save** button.
- **Save or Enter:** saves the name and keeps the dialog open. The field is then replaced by "Saved. bigbud will call you {name}.", announced politely to screen readers. When the trimmed field is blank, Save is disabled and Enter does nothing. The save hook reports success for an unchanged blank value, so its result alone must not trigger the confirmation.
- **If saving fails:** the existing error toast appears, and the typed name stays in the field.
- **Closing with an unsaved name:** every way of closing saves it, as skipping the tour does. The dialog closes at once. If a save is already running, closing joins it instead of starting another. If the save fails, the toast explains it and the name can be set in Settings → General.
- **Asked once:** closing the dialog ends the offer, even if the card was ignored. Quitting while it is open does not. This is remembered per desktop installation or browser, while the name is shared by the bigbud instance. Someone who ignores the card on the desktop could therefore be asked once more in a browser.
- **New users who skipped the name in the tour:** they get this one reminder with their first What's new dialog.
- **Several windows:** a dialog with a typed but unsaved name, or a save in progress, is not closed by another window.
- **Connection screen:** if it replaces the app, the open dialog returns afterwards, but text typed and not saved is lost. This is rare and accepted.

### Content and copy

- **Header:** the bigbud logo (`BigbudLogo`, decorative), the title, then the subtitle.
- **Subtitle:** "Updated from {from} to {current} · {date}"; "Updated to {current} · {date}" when unknown; "Version {notes version} · {date}" when opened from Help.
- **Name card:** shown first when it applies, as described above.
- **Highlights:** the title is the expand button. The summary is always visible below it in muted text. Expanding shows the linked section.
- **Rest of the release:** a small label, "More in {notes version}", then the latest release's sections that no highlight links to, all collapsed.
- **Footer, always visible:** **Full changelog** on the left, with `ArrowUpRightIcon` immediately before the label. **Got it** on the right.

## Phases

### Phase 1: Extract and validate the notes

Goal: get validated notes into the web build. Independently safe: nothing visible changes.

1. Add `/Users/youpele/DevWorld/bigbud/packages/shared/src/changelog.ts` and a `./changelog` export in `/Users/youpele/DevWorld/bigbud/packages/shared/package.json`. It is a pure function with no file access:

   ```ts
   interface WhatsNewSection {
     id: string;
     title: string;
     markdown: string;
   }
   interface WhatsNewHighlight {
     title: string;
     summary: string;
     section: WhatsNewSection;
   }
   interface WhatsNewNotes {
     version: string; // "0.5.0"
     dateLabel: string; // "24 December, 2026"
     highlights: WhatsNewHighlight[];
     otherSections: WhatsNewSection[];
   }
   function extractWhatsNew(markdown: string): WhatsNewNotes;
   ```

   - Normalise Windows line endings. Accept a straight or curly apostrophe in "What's new?". Ignore headings inside code fences.
   - Build anchors for every heading in the file with the website's slug and duplicate rules. Resolve highlights against the **whole** file, because a later small release may keep highlights that link to older sections.
   - Accept old headings such as the version range as block boundaries. Validate only "What's new?", the newest release and the linked sections.
   - Rewrite in-page links inside extracted text to `https://bigbud.app/changelog/#…`. Other links must be full `https:`, `http:` or `mailto:` addresses, because `openLink` rejects relative ones.
   - Throw an error with the line number for: no "What's new?" or no highlights; a highlight in the wrong form; an anchor that matches nothing; a relative link in the extracted text; a newest release heading that is not `## v<version> (<date>)`; a newest release with no sections; or text between that release heading and its first section.

2. Add `/Users/youpele/DevWorld/bigbud/apps/web/src/dev/whatsNewPlugin.ts`, a Vite plugin that serves the virtual module `virtual:bigbud-whats-new` as JSON (`WhatsNewNotes | null`), and register it in `/Users/youpele/DevWorld/bigbud/apps/web/vite.config.ts`. Declare the module's type in a separate ambient `.d.ts` file under `/Users/youpele/DevWorld/bigbud/apps/web/src/`.
   - **Build:** an extraction error fails the build.
   - **Dev server:** log a warning and serve `null`, so a half-edited changelog does not break the app. Watch the file and reload the module when it changes.
   - Vitest uses the same Vite config, so tests get the module too.
3. In `/Users/youpele/DevWorld/bigbud/apps/web/turbo.jsonc`, add a `build` task whose `inputs` are `$TURBO_DEFAULT$` and `$TURBO_ROOT$/docs/CHANGELOG.md`. Read the installed Turbo docs first, as the project instructions require. Confirm that `dependsOn` and `outputs` are still inherited.
4. Add tests:
   - `/Users/youpele/DevWorld/bigbud/packages/shared/src/changelog.test.ts`: each rule and error above, plus the **real** changelog. CI then catches a broken edit before a release.
   - `/Users/youpele/DevWorld/bigbud/apps/marketing/src/lib/changelogAnchors.test.ts`: every extracted highlight anchor exists in the HTML from the site's `renderMarkdown`. Import the shared file by relative path, so marketing gains no dependency.

`changelogSeo.ts` stays as it is. Moving it to the shared package would change the marketing site's dependencies for no user benefit, and the test above guards against drift in the one rule both sides need.

**Exit:** tests pass, and a Turbo dry run lists `docs/CHANGELOG.md` among the inputs of `@bigbud/web#build`, with `dependsOn` and `outputs` unchanged.

### Phase 2: Seen state and dialog, opened from Help

Depends on Phase 1.

1. Create `/Users/youpele/DevWorld/bigbud/apps/web/src/components/whats-new/`:
   - `WhatsNewDialog.logic.ts`: `resolveWhatsNewStart`, the subtitle and the record to write on close.
   - `WhatsNewDialog.storage.ts`: the key, its schema and safe reads and writes, using `getLocalStorageItem` and `setLocalStorageItem`.
   - `WhatsNewDialog.content.ts`: loads the virtual module with a dynamic import, so the notes stay out of the startup bundle.
   - `WhatsNewDialog.markdown.tsx`: the small renderer described below.
   - `WhatsNewDialog.tsx`: the dialog.
2. Add `/Users/youpele/DevWorld/bigbud/apps/web/src/stores/ui/whatsNew.store.ts`, modelled on `welcomeTour.store.ts`. It holds whether the dialog is open, how it was opened (`update` or `help`), the notes and the subtitle details. It also holds the current version and dev flag, defaulting to `APP_VERSION` and `import.meta.env.DEV`. The dialog, its close function and the coordinator all read these two values from the store, so tests can set them in one place. Add a tests-only reset for the store, the page-load flags and the in-memory seen flag, as `/Users/youpele/DevWorld/bigbud/apps/web/src/components/settings/DatabaseCompaction.runState.ts:64` does.
3. Rendering: use the existing `react-markdown` dependency with `skipHtml`, its default URL filtering, and an allow-list of paragraphs, bold, italic, lists, inline code and links. Set `unwrapDisallowed` so that text inside any other element is kept. Images and raw HTML never render. Reuse the `chat-markdown` styles at `text-sm`; summaries are muted.
4. Links: show `ArrowUpRightIcon` (`aria-hidden`) immediately before every link's label, including links inside the notes. On click, close the dialog, then call `openLinkFromClick`. Full changelog uses the existing `ABOUT_CHANGELOG_URL`.
5. Closing: Got it, the close button, Escape, Full changelog and note links all use one close function. Clicking outside does nothing, as in the welcome tour, so a stray click at startup cannot dismiss it. Write the record only when the notes match the current release, the build is not a dev build and it is not a downgrade. Write through the one helper described in [When it opens](#when-it-opens), so a browser tab still running an old version cannot undo a newer tab's record.
6. Keyboard and screen readers:
   - Focus starts on the title (`tabIndex={-1}`), not on Got it, so a key pressed while typing cannot dismiss the dialog.
   - Each expand button sits inside a heading, exposes its expanded state and is linked to its summary with `aria-describedby`.
   - The dialog uses `DialogTitle` and `DialogDescription`. Closing returns focus to where it was.
7. Layout: use the standard `DialogPopup`, half the window wide but never narrower than the standard 512 px unless the window is (user request, 2026-12-24), a 22 px high logo, and the existing theme colours only. The header and footer stay fixed while the list scrolls. Long text wraps with no sideways scrolling at 320 px.
8. In `/Users/youpele/DevWorld/bigbud/apps/web/src/components/sidebar/SidebarHelpMenu.tsx`, make What's new? open the dialog. If the notes are unavailable, open today's website link instead. Keep closing the mobile sidebar. The other Help items do not change.
9. Mount the dialog beside `WelcomeTourDialog` in `/Users/youpele/DevWorld/bigbud/apps/web/src/routes/__root.tsx`.

**Exit:** Help opens a complete, accessible dialog, including in development.

### Phase 3: Open once after an update

Depends on Phase 2.

1. Add `WhatsNewCoordinator.tsx` in the same folder. It applies the rules, writes the quiet records at once and waits its turn as designed above. Take the version and dev flag from the store, and accept the notes loader as a prop with a production default. Vitest runs as a dev build at version `0.1.613`, so without this, tests always stop at rule 1 and closing never writes a record. Skip loading the notes when the record already shows this exact version with notes seen for the same release.
2. Mount it in `/Users/youpele/DevWorld/bigbud/apps/web/src/routes/__root.tsx` next to the dialog, only once server config is loaded.
3. Listen for `storage` events on the key. If the dialog was opened by an update, close it, without writing, when another window records these notes as seen. Leave it open if the user opened it from Help.
4. Leave `WelcomeTourDialog.firstLaunch.ts` unchanged. Reuse its exported function and delay.

**Exit:** every acceptance criterion except the name card passes in automated tests.

### Phase 4: Ask existing users for their name

Depends on Phase 3. Part of the v0.5.0 work.

1. Create `/Users/youpele/DevWorld/bigbud/apps/web/src/components/settings/GreetingNameInput.tsx` with the shared field and the `GREETING_NAME_TITLE` constant, and update the imports. Keeping the constant there avoids a circular import. Use the field in the Settings row, the tour and the card. Settings passes in its width and save-on-blur; the tour passes `data-welcome-autofocus`. The card uses neither. Behaviour and copy in Settings and the tour stay the same.
2. Add `WhatsNewDialog.nameCard.tsx` in the What's new folder. Build it from `GreetingNameInput`, `useGreetingNameDraft` and the existing `Button`. The card owns the draft through that hook.
3. While mounted, the card registers two functions with the What's new store and removes them when it unmounts:
   - `hasUnsavedName()`: true for a non-blank draft that differs from the saved name, or while a save is running.
   - `saveUnsavedName()`: starts that save, or joins the one already running.
4. Add the offer decision to `WhatsNewDialog.logic.ts` and keep it in the store. Read `greetingName` only after server config has loaded.
5. The shared close function calls `saveUnsavedName()` and closes without waiting. For a dialog opened by an update, it always saves `nameAsked: true` through the write helper, even when the version fields must not change.
6. The coordinator's `storage` listener leaves the dialog open while `hasUnsavedName()` is true.
7. Keep starting focus on the dialog title, not on the name field.

**Exit:** all acceptance criteria pass in automated tests, then in a packaged beta.

## Risks And Decision Gates

| Risk                                                   | Mitigation                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| A changelog mistake blocks a release build             | Intended. The shared test reports it earlier in CI, with the line number.                                                 |
| Stale notes from the build cache                       | The Turbo input in Phase 1, checked with a dry run.                                                                       |
| A release has no changelog entry                       | The dialog stays closed (rule 4). Before each stable tag, check that the newest entry matches the version.                |
| The dialog opens while someone is typing               | Focus goes to the title, so keys do nothing harmful. Some typing may be interrupted. The welcome tour has the same limit. |
| A future overlay matches none of the selectors         | The dialog could open over it. Keep the list in one constant and test every current overlay type.                         |
| A new user's notes fail to load during their first run | They could see the dialog on a later start. Accepted: the notes ship with the app, so this should be rare.                |
| The name card distracts from the notes                 | It is one compact, optional card, shown once and only when no name is saved.                                              |
| v0.5.0 is delayed                                      | Phases 1 and 2 are useful alone. Shipping without Phase 3 would need the user's decision.                                 |

**Rollback:** remove the coordinator mount to stop automatic opening; Help keeps working. The unused storage key is harmless. No server data or migration is involved.

**Gates:** implementation starts only after the user approves this plan. Every commit, push and broad check needs its own approval.

## Testing And Validation

### Automated

| Layer                              | Must cover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared unit tests                  | Extraction, duplicate anchors, a highlight linking to an older release, Windows line endings, each error, the real changelog                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Web unit tests: logic              | All seven rules; beta to beta; beta to stable; a beta built before its entry; skipped version; downgrade then upgrade; all three subtitles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Web unit tests: storage and plugin | Invalid record or version, failed write, an old tab closing after a newer record; quiet writes never clear `nameAsked`; Phases 2 and 3 keep `nameAsked` unchanged; build error versus dev fallback                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Browser tests: dialog              | Each way of closing writes the expected record; no record in a dev build, on a downgrade or for another release's notes; outside click, expand by keyboard, starting focus, link arrow and closing before opening (with test notes, as v0.5.0 has no links), no images or HTML, 320 px width                                                                                                                                                                                                                                                                                                                                                                               |
| Browser tests: coordinator         | Waits for tour, connection, unknown and running rebuild, hidden page and each overlay type, including the mobile sidebar and expanded image; new user finishes the tour, quits and restarts; remount; second window closes an update dialog but not one opened from Help; bound window; timers cleaned up                                                                                                                                                                                                                                                                                                                                                                  |
| Browser tests: name card           | Shown only after an update with no name and not asked before; hidden from Help; Help first, then shown at a later update; ignored, then not shown for the next release; restart while open shows it again; Save, Enter, blank Enter and IME; failed save keeps the text; every way of closing saves a typed name, including a note link; closing during a save sends one request and shows one toast on failure; failed save after closing; a name arriving with and without an edit; an old tab closing after a newer version's quiet record; reminder for a user who skipped the tour's name step; second window with an unsaved name; starting focus stays on the title |
| Browser tests: Help                | Opens the dialog; falls back to the website; other links unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Update `/Users/youpele/DevWorld/bigbud/apps/web/src/components/sidebar/SidebarHelpMenu.browser.tsx`, which currently expects the website link. Check `/Users/youpele/DevWorld/bigbud/apps/web/src/routes/-__root.startup.browser.tsx`, which mocks the root's children. Run `/Users/youpele/DevWorld/bigbud/apps/web/src/components/welcome-tour/WelcomeTourDialog.browser.tsx` and `/Users/youpele/DevWorld/bigbud/apps/web/src/components/settings/GeneralSettingsGreetingName.browser.tsx` to show that the shared field changed nothing.

Focused commands from the repository root (never `bun test`):

```sh
bun run --cwd packages/shared vitest run src/changelog.test.ts
bun run --cwd apps/marketing vitest run src/lib/changelogAnchors.test.ts
bun run --cwd apps/web vitest run src/components/whats-new src/dev/whatsNewPlugin.test.ts
bun run --cwd apps/web test:browser src/components/whats-new src/components/sidebar/SidebarHelpMenu.browser.tsx src/routes/-__root.startup.browser.tsx src/components/welcome-tour/WelcomeTourDialog.browser.tsx src/components/settings/GeneralSettingsGreetingName.browser.tsx
bun run --cwd packages/shared typecheck
bun run --cwd apps/web typecheck
bun run --cwd apps/marketing typecheck
bunx turbo run build --filter=@bigbud/web --dry=json
```

Also run `bunx oxfmt --check` and `bunx oxlint` on an explicit, non-empty list of changed files, and confirm each changed code file has at most 400 lines.

### Build check

Run `bun run --cwd apps/web build`. Confirm that the notes are in their own chunk and that text from an old release, such as the v0.4.0 heading "Run bigbud on Your Own Linux Server", is absent from the output.

### Manual

1. In development, open Help → What's new?. Check light, dark and translucent themes, a small window and VoiceOver.
2. In a packaged beta stamped `0.5.0-beta.N` by the release workflow, use an existing **beta-channel** profile that has finished the welcome tour. A stable profile is not picked up, because each channel has its own data folder. Quit while the dialog is open and confirm that it returns at the next start. Then close it, restart and confirm that it stays closed.
3. Use two existing beta profiles that have no name and have not seen the v0.5.0 notes. In the first, save one from the card and confirm that a new chat greets you by it. In the second, ignore the card, close the dialog, restart and confirm that it does not return.
4. With a fresh profile, confirm that only the welcome tour appears.
5. Repeat step 2 offline, using a profile that has not seen these notes. The stable update from v0.4.3 to v0.5.0 follows the same rules but is not covered by a beta. Check it after release, or earlier with a stable-version test build if the user approves one. Record Windows and Linux results separately from macOS.

Local packages report `0.1.613`, so they cannot test automatic opening unless the package versions are stamped first. Do not leave stamped versions in the working tree.

## Acceptance Criteria

- Updating from v0.4.3 to v0.5.0 opens the dialog once, reading "Updated to 0.5.0 · 24 December, 2026" (or the final release date). The next update can name the previous version.
- After any way of closing it, it does not return for v0.5.0 in that installation or browser, including after Restore defaults.
- A new user sees only the welcome tour.
- It never opens over the states listed in [Waiting its turn](#waiting-its-turn).
- Every highlight expands to its full section, and every other v0.5.0 section is present once.
- It works offline, and the full changelog is not in the bundle.
- A broken highlight link fails the shared test and the web build.
- Help → What's new? opens it, and the welcome tour behaves as before.
- An existing user with no name sees the name card once, in the first update dialog. Someone with a name never sees it. A saved name appears in Settings → General and in new-chat greetings.
- A name typed in the card is saved however the dialog is closed.
- After that dialog is closed, the card never returns in that installation or browser, even if it was ignored and even after later updates.

## Implementation record

Phases 1 to 4 were implemented on 24 December, 2026.

- **Layout, at the user's request:** the logo is about a third smaller, and the dialog is half the window wide with a 512 px minimum.
- **Defect found in review:** hiding the dialog in a mount effect left an invisible backdrop over the app. The coordinator now waits one frame, and a remount test covers it.
- **Automated checks:** focused unit tests, browser tests, type checks, lint, formatting and the web build pass for the changed files. No full suite was run.
- **Known failure outside this change:** `apps/web/src/routes/-__root.startup.browser.tsx` fails in `MaintenanceCoordinator`, which needs a router the test does not provide. This was established by reading, not by running the original code.
- **Not recorded:** VoiceOver, the packaged beta (including offline use), and Windows and Linux.

## Plan validity

- Based on `dev` at `f7fe75d79b9`. The 32 uncommitted paths at the start belonged to other threads, and none are files this plan changes. No v0.5.0 tag existed in the repository on 24 December 2026. Those paths were then committed by their own threads. `dev` was at `d51d6e63c13` when this plan was last checked, and none of the commits in between touch the web app, the changelog or the other code this plan relies on.
- **Independent review:** three rounds requested, three completed. Round one led to ten changes. Round two found one must-fix gap (tests could not prove that closing is remembered), three smaller corrections and one optional improvement; all five are included. The name card was then added. Round three focused on it and found six gaps and five optional improvements; all eleven are addressed. The edits after round three were self-checked, not independently reviewed again.
- No tests or builds were run for this plan. The five anchors and the size of the v0.5.0 block were checked with a read-only script.
- Recheck this plan if the root route, welcome tour, `localStorage` helpers, changelog format or release version stamping changes, or if v0.5.0 ships first.

## Handoff notes

- Implement Phases 1, 2, 3 and 4 in order, in the current checkout, without a worktree.
- Do not reopen the settled decisions. Raise new evidence with the user instead.
- Do not edit the changelog or touch other threads' uncommitted files.
- After the feature is verified, tell the user that the changelog skill (kept outside this repository) could mention the required "What's new?" format.

## Open Questions

None block implementation. A1–A6 are defaults the user can change when approving the plan.
