# macOS permissions section and platform-specific settings

**Date:** 25 December, 2026
**Status:** Implemented on `dev`, uncommitted. Manual checks in the macOS app remain.
**Owner:** implementer agent, for bigbud desktop and web
**Inspected branch and commit:** `dev` at `8fd239c21c3`

## Summary

Add one **macOS permissions** section to Settings → AI, after File Access. Voice and Computer Use link to it. Settings that exist only on macOS carry a clear macOS label, and platform-specific settings never appear on another platform. Tidy the AI page at the same time.

## Related Work

- Bigbud note and Kanban card: None identified. Requested in the bigbud thread "STT Correction (A)".
- [bigbud voice plan](2026-12-14-bigbud-voice-plan.md)
- [Cua driver upgrade plan](2026-12-15-cua-driver-upgrade-plan.md)

## Problem

- On macOS 27.3 the installed app could not paste dictation into other apps. The saved Accessibility grant belonged to an ad-hoc signed local build that shared the ID `ai.bigbud.desktop`. macOS logged `Failed to match existing code requirement`, while its switch still looked on.
- Voice only said "Auto-paste unavailable" and offered "Check system access". Neither names the permission.
- macOS 27.3 renamed the page to "System & App Protection Override".
- Computer Use holds the only permission status and links, split over two rows.
- Some macOS wording appears on every platform: File Access, the speech model catalog, voice storage and settings search.

## Goals

- **G1.** One macOS permissions section: Accessibility, Screen Recording, Microphone, Full Disk Access. Status for the first three; every row opens its System Settings page.
- **G2.** Status comes from the app itself, works with Computer Use off, and refreshes on returning to bigbud. Reading it never prompts.
- **G3.** It uses the page name of the running macOS version and explains how to replace a stale entry.
- **G4.** Voice → General, the dictation warning and Computer Use link to the section. The voice pill names Accessibility.
- **G5.** macOS-only rows elsewhere show a macOS badge.
- **G6.** The section, macOS links, macOS wording and their search results are absent on Windows, Linux and in a browser, including a browser running on a Mac.
- **G7.** An unpackaged non-dev build has its own bundle ID. The dev app is not re-signed.
- **G8.** AI page order: Text generation, Floating assistant, Computer Use, Agent Access, File Access, macOS permissions, Delegated threads. "Folder access status" and the Voice shortcut are removed from it. Search moves to Settings → General, before Browser.

## Non-Goals

- Detecting the macOS 27.3 "Choose Apps" partial grant.
- Resetting macOS grants from bigbud.
- Changing microphone, Computer Use or file access behaviour on Windows and Linux.

## Design

1. **Bridge.** `getSystemPermissions` and `openSystemPermission` are optional bridge methods that the preload exposes only on macOS. Their presence is the renderer's single "macOS desktop app" check (`isMacDesktopApp`), so a Mac browser never matches.
2. **Desktop.** `systemPermissions.ts` reads status without prompting. Opening Accessibility asks macOS first when access is missing, so bigbud is offered in the list, then opens the page. A first microphone request uses the system prompt. The permission name is validated.
3. **Web.** A shared query hook feeds the section, the Voice row, the dictation warning and Computer Use.
4. **Layout.** `SettingsRow` gains `macOnly`, which renders the badge. Search items gain `macOnly`.
5. **Computer Use.** On macOS its row shows one status line, a link and "Check access" when the driver offers it. Other platforms keep the generic row. Attribution and host bundle move to the driver's Details.
6. **Launcher.** The non-dev launcher uses `ai.bigbud.desktop.local`. Each build keeps its own metadata file (`metadata-local.json` for non-dev), because a shared file made each build re-sign the other and drop its grants. The copy keeps relative framework symlinks, which signing requires.

## Validation

- Unit tests: desktop status, opening and platform gating; IPC authorization; search filtering; Computer Use markup on macOS, Linux and a Mac browser.
- Browser tests: the section, live refresh, links, AI page order, Voice row and warning.
- Focused formatting, lint, the 400-line limit and typechecks for contracts, desktop and web. No repository-wide checks.
- By hand: the Accessibility link opens the renamed page on macOS 27.3.

## Risks

- Apple may change the page links. A failed open shows an error toast.
- macOS can report Screen Recording as off until bigbud restarts. The section says so.

## Rollback

Revert the change. No stored settings or data formats change.

## Progress

All goals are implemented. One independent review found three defects, all fixed and tested: a stale "Waiting for approval" in Computer Use after returning from System Settings, a link that led nowhere during a settings search, and macOS wording in the welcome tour on every platform. The fixes have not had a second review.

The local launcher was built once and signed as `ai.bigbud.desktop.local`; the dev app was unchanged. Not yet checked in the running app: that the Accessibility link opens the renamed page on macOS 27.3.
