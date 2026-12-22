# Maintenance

Open **Settings → Maintenance** in the main desktop window. Leave bigbud running, including minimized, for scheduled work. There is no system-wide updater that runs while bigbud is closed. In a source checkout, run `just build-maintenance` first. See [developer commands](COMMANDS.md).

## What the switches mean

- **Automatic checks** looks for available versions. Choose every 1, 3, 7, 14 or 30 days. The default is 3 days. **Check now** asks for a check, not an installation.
- **The maintenance window** defaults to 02:00–05:00 in the controlling computer's local time. Overnight ranges are allowed. A missed window does not authorize an install outside it. Update now runs the chosen job in the background without enabling future updates.
- **Automatic updates** starts on only for an eligible desktop app. Other programs and remote computers require separate opt-in. The app does not change a vendor's own update policy. Battery restrictions apply where reported. Automatic updates pause by default on connections reported as metered or constrained by macOS, Windows or Linux NetworkManager. Unknown costs do not pause updates. Version checks may still use data.
- **Missing dependencies** are feature-specific setup hints, not a list of programs everyone needs. Maintenance never installs missing tools. Use the original installer or the feature's setup flow.

## Coverage in this checkout

| Installation           | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bigbud desktop         | Uses the existing release channel and updater. Eligible downloads run in the background. A staged update can apply on an ordinary safe quit within the window. If safe activation cannot be established, use the existing explicit restart control. Quiet activation is gated off on Windows. Development builds, unsigned macOS and Windows builds and non-AppImage Linux distributions do not receive unattended installs. |
| bigbud remote agent    | Opt in per known, previously verified host. Only managed SSH targets with a verified root can appear. A candidate is prepared separately and requires an authorized fresh connection. Existing work stays on its current runtime. This is not permission to update remote operating-system packages or the separate managed backend.                                                                                         |
| Managed remote backend | Shows the last deployment and cached status without making an SSH connection. Use the existing manual backend update flow for backup, drain and interruption consent.                                                                                                                                                                                                                                                        |
| Managed Copilot        | Uses bigbud's pinned compatible runtime and existing installer. Bundled copies follow the app. A standalone CLI is not replaced with a managed copy.                                                                                                                                                                                                                                                                         |
| Tools and providers    | See [tool updates](#tool-updates). bigbud updates a tool only through the installer that put it there.                                                                                                                                                                                                                                                                                                                       |

## Tool updates

bigbud finds the installer that owns each tool, asks the matching release source for a newer version, and runs that installer's own update command. It never switches installers, changes a release channel, runs a downloaded script itself or asks for admin rights.

1. **Update now** previews the exact change. If other packages would change or a service would restart, you see the full list first. If the list changes after you approve it, bigbud asks again.
2. The update waits only for chats and programs that use that tool. New messages to its provider queue meanwhile. Idle chats are closed after their session is saved, and resume with your next message. While it waits for a program outside bigbud, a connection or another update, your chats keep working.
3. The installer runs on its own. Quitting or crashing bigbud does not stop it, and it is never started twice. After an hour, the row explains how to check on it. If bigbud cannot reach its own helper for about an hour, it reports the update as failed and lets the provider's chats continue.
4. bigbud then checks the installed version itself. Only that check counts as success. If a new single-file program does not start, bigbud puts the old copy back.

You can cancel until the installer starts. An update that cannot start within a day expires without installing anything.

### Supported routes

A new route is turned on only after a real update, an interrupted update and a failed update were [recorded](validation/2026-12-22-tool-update-routes.md) on a disposable installation. Everything else can still be checked, and its row says why bigbud cannot update it.

| Tool                                         | Installer            | Update now             | Automatic updates |
| -------------------------------------------- | -------------------- | ---------------------- | ----------------- |
| GitHub CLI, Poppler, Tesseract               | Homebrew             | Yes                    | Opt in            |
| oh-my-pi                                     | Its own updater      | Yes                    | No                |
| Codex                                        | Homebrew cask        | Mac with Apple silicon | No                |
| Claude Code, Pi, Devin, Antigravity, Copilot | Their own updaters   | Mac with Apple silicon | No                |
| OpenCode                                     | Its own updater      | No, check only         | No                |
| CLIProxyAPI                                  | Homebrew             | No, check only         | No                |
| Muse Code                                    | Its own updater      | No, check only         | No                |
| Cursor                                       | Its own updater      | No, no version source  | No                |
| Claude Code, Devin                           | Homebrew cask        | No, check only         | No                |
| Codex, Pi, Copilot                           | npm, pnpm, Bun, Yarn | Mac with Apple silicon | No                |
| Claude Code                                  | npm                  | Mac with Apple silicon | No                |
| Claude Code                                  | pnpm, Bun, Yarn      | No, check only         | No                |
| OpenCode                                     | npm, pnpm, Bun, Yarn | No, check only         | No                |
| Any tool on Windows                          | Any                  | No, update it yourself | No                |

Package managers have their own limits:

- **npm:** the package must be a normal global install from the public registry. Linked packages stay check-only.
- **pnpm:** version 11 or newer. An older pnpm can remove a tool when its update fails, so bigbud leaves those installs alone. A tool that was installed in one command together with other packages also stays check-only.
- **Another registry:** if the manager's settings name a registry other than the public one, its tools stay check-only.
- **Yarn:** Yarn classic only. It can take several minutes, because it downloads a tool's files for every system.

A service that an update affects is restarted only if it was already running, and by whoever started it. After an OpenCode update, bigbud reconnects by itself. If that fails, a dialog offers to restart bigbud. Queued messages are kept either way.

### Your own update command

If bigbud can't update a tool, or you prefer another way, type the command yourself. Open the tool's details in Settings → Maintenance and choose **Use your own command**. To have bigbud update something it doesn't list, choose **Add a tool** and enter a name and a command, for example `brew upgrade ripgrep`, `npm install -g typescript@latest` or a `curl` installer.

- **It runs exactly as typed**, through `/bin/sh`, with your account, home folder and PATH. Shell aliases and settings from your shell profile are not loaded. It can't answer questions or enter a password, so `sudo` fails.
- **Only the main desktop window can add or change a command.** Chats, agents, phones and remote computers can't.
- **Update automatically** runs the command once per check interval, inside the maintenance window. bigbud can't tell beforehand whether a new version exists. You are told when the version changes or the command fails.
- **Program** is optional for a tool you add. bigbud runs it with `--version` to show the version and to check that the tool still starts. Without it, a command that ends without an error counts as a success.
- **Website** is optional. bigbud loads `/favicon.ico` from that site to show its icon, and asks no other service.
- **Chats:** a command for a provider's tool waits for that provider's chats, like any other update. A tool you added waits for nothing.
- **OpenCode:** bigbud restarts its running service after your command. Other apps may be using that service.
- **After a failure**, choose **Update now** once the cause is fixed. Automatic runs stay paused until your command succeeds or you dismiss the problem.
- **If bigbud quits or crashes** while your command runs, the command keeps going and its exit code is kept, so the result is judged as usual. If even that is lost, bigbud says it can't tell whether the command worked and asks you to choose **Update now**. That is not reported as a problem.
- **Nothing is backed up.** bigbud doesn't know which files your command changes, so it can't put an old version back.

A repair chat names only the program your command starts with, and the command's own words are removed from the output, apart from package names of common installers. The command itself is saved in bigbud's database. Don't put secrets in it. Your own commands are not available on Windows.

## When something fails

A brief connection loss or busy session is not a failure. A failed update creates one problem notice and one prepared chat:

- **Review and send** opens a new chat with a prompt that asks for a diagnosis and a fix. It uses your last-used provider and model. Nothing is sent until you press send, and your other drafts are not touched.
- **Dismiss** closes the notice without calling a model.
- **When an update fails** in Settings → Maintenance can let bigbud send the prompt for you. It is off by default and sends at most once for the same failure. A model call can count against your usage allowance.

The repair is a normal, visible chat with your usual access settings. Installer output in the prompt is shortened, and known secrets, email addresses and home paths are removed. Read it before you send it. The notice closes only when bigbud itself finds a working new version. The agent saying it is fixed is not enough.

Automatic updates of a tool pause while its problem is open.

Diagnostic snapshots use a separate encryption key per incident, protected by the desktop system keyring. Without secure storage, maintenance still records a failure notice but does not send private diagnostics to a model. The archive uses a 30-day lifetime from capture and retains up to 100 closed records per profile. SQLite retains the minimal version and installation identifiers needed for reconciliation, not the diagnostic snapshot.

### Emergency stop and recovery

To stop new maintenance writes, set `BIGBUD_MAINTENANCE_STOP=1` before launching bigbud or place an empty `maintenance.stop` file beside the backend’s `state.sqlite`. The stop stays active until the marker and environment setting are absent and bigbud restarts. It also blocks service restarts and automatic repair messages. It does not kill a running installer, roll back files, clear opt-ins or stop notification delivery. Updates that have not started wait. Check Maintenance before re-enabling updates.

If a transaction was interrupted, first check the installation through its original installer. Do not retry an uncertain write or switch package managers. Keep the existing backend database and delivery receipts, preserve referenced remote builds, and use the supported signed release on the original channel for recovery. Restoring an old database does not restore expired or revoked evidence. The desktop stores hashed revocations separately in its private user data; do not roll back that ledger alongside the backend state. A missing or unreadable ledger with existing evidence blocks further access. A full-system rollback that rewinds all stores is not qualified.

## Testing an update route

Use a disposable home folder, never your own. The worker refuses the account's real home folder, and every path must be inside the disposable one.

1. Install an older version of the tool in the disposable home folder, using the installer you want to test.
2. Run `just qualify-maintenance --tool <name> --home <folder> --launcher <path>` for a real update. Add `--watch <file>` for each settings or login file that must stay the same.
3. Start again from the older version with `--mode quit`, which kills the worker while the installer runs.
4. Start again with `--mode fail`, which cuts the installer off the network. The old version must still work.
5. Record the results in `docs/validation/`, then turn the route on in `crates/bigbud-maintenance/src/route/table.rs`.

Tool names are the worker's own, such as `claude_code`, `codex`, `open_code` or `pi`. Automatic updates also need three clean updates across at least two releases.

### GitHub-hosted qualification

Use [Maintenance qualification (no publish)](../.github/workflows/maintenance-qualification.yml) under **Actions → Run workflow** once the workflow is on the default branch. Dispatch the reviewed ref. Pushes to `ci/maintenance-qualification` run only the fixture matrix. No pull request or schedule starts this workflow.

- **fixtures** (default): run focused native, server and desktop checks on Linux, Windows and macOS. No provider installation or model call.
- **windows-handoff** (explicit opt-in): select this scenario in the registered maintenance workflow to run only the [Windows handoff workflow](../.github/workflows/maintenance-windows-handoff.yml) from the same commit. This tests unsigned NSIS install, replacement and file-lock handling on a disposable Windows runner. It cannot certify signed, running-app activation or change the Windows quiet-install gate.

If the Windows workflow is not listed separately in Actions, dispatch the registered parent by ID with the [Windows qualification command](COMMANDS.md#disposable-maintenance-qualification) after verifying that `dev` points to the reviewed revision.

The Windows job retains build and smoke-test evidence for seven days, including on failure. These tests do not qualify unattended mutation, Windows silent activation, signed application updates, authenticated SSH hosts, or real repair-provider calls. The workflow never publishes a release or changes the application's allowlist.

## Qualification

Tests use offline fixtures and local worker processes. Route evidence comes from disposable installations. Still required before release: quitting and crashing a signed, packaged build during an update, a live OpenCode reconnect, Linux and Windows routes, and physical remote hosts. See the [December 15 plan](plans/2026-12-15-maintenance-plan.md) and the [tool updates plan](plans/2026-12-22-tool-updates-and-repair-threads-plan.md).
