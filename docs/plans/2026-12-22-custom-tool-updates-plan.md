# Custom update commands, custom tools and package managers

**Status:** Implemented and reviewed twice. Follows the [tool updates plan](2026-12-22-tool-updates-and-repair-threads-plan.md).

## Goal

1. Codex, Copilot and Antigravity updates stay on (user decision, 22 December 2026).
2. bigbud updates tools installed with npm, pnpm, Bun or Yarn.
3. A user can type the command that updates a listed tool, mainly when bigbud can't identify its installer.
4. A user can add any tool by name and update command, and have bigbud run it automatically. A logo is optional.

## Decisions

- **Same engine.** Commands run through the existing `bigbud-maintenance` crate and its journal: one run per update, never killed, survives a quit, redacted output, one repair thread on failure. No new crate or service.
- **One exception to "never send a command line".** The worker accepts a command only as a `user_command` installation. The server takes it only from the saved setting, which only the main desktop window can change. Agents, chats and remote clients cannot.
- **Shell.** `/bin/sh -c`, closed input, the user's own PATH and home. Commands that ask a question or need `sudo` fail; the form says so.
- **Version.** Listed tools use their own version check. For added tools the user may name the program, and bigbud runs `<program> --version`. Without it the version is unknown and success means the command ended without an error.
- **When it runs.** bigbud can't know whether a newer version exists. With automatic updates on, it runs the command once per check interval, inside the maintenance window. **Update now** always works.
- **Consent.** Saving the command is the approval. Changing the command needs a new save, which sets automatic updates again.
- **Chats.** A command for a provider's tool holds that provider's chats and waits for running work, as any update does. Added tools hold nothing and wait for nothing.
- **Same installer.** A command that starts with `brew`, `npm` and so on never runs beside bigbud's own update through that program.
- **Failure.** Nobody knows which version a command should bring, so a repair is confirmed only by choosing **Update now**, not by a separate check.
- **OpenCode.** Saving a command also approves restarting its shared service afterwards. The form says so.
- **Logo.** Only from a website the user enters, loaded straight from that site. No lookup service learns which tools someone has. Without one the row shows no picture.
- **Windows.** Off, like every other route there.
- **Package managers.** Turned on per tool and manager only after an update, an interrupted update and a failed update pass in a disposable home. npm keeps no record of a global install's source, so its own folder layout is accepted instead. A record that names another source still blocks the update.

## Acceptance

- [x] A saved command runs once, survives a worker crash and reports the new version.
- [x] A failing command creates one incident with redacted output; secrets in the command never reach a prompt.
- [x] Editing or removing a command stops its automatic updates; it can't change during an update.
- [x] Automatic commands run once per interval, only in the window, and stop while a problem is open.
- [x] An added tool can be created, edited, updated and removed in Settings → Maintenance.
- [x] Each package manager route that is on has recorded evidence.
