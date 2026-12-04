# Direct SSH terminal agent hooks

> **Status: In progress.** Step 1 is built: `bigbud-remote-agent --terminal-hook-relay` with tests covering the private env file, pane isolation, status routing and shutdown cleanup. Steps 2–6 are not started. They change the Rust SSH owner, the `ssh-owner` protocol and deployment staging, which the concurrent `feat/ssh-rust-only` work is editing, so they should be built on that branch, or after it lands, to avoid merge conflicts. Parent: [Rust terminal agent hooks plan](2026-11-30-rust-terminal-agent-hooks-plan.md), Phase 3 item 2.

## Summary

Bring the remote-agent hook model to Direct SSH terminals. The pane is a local `ssh` child owned by the Rust SSH owner, and the remote side is the user's login shell, so nothing from bigbud runs beside it. Add a host-local helper (the existing `bigbud-remote-agent` binary, deployed through the owner's staging), started on a separate no-PTY SSH channel as a **hook relay**. The relay runs the same Rust hook runtime used by remote-agent terminals and streams reduced status to the owner. The pane's shell gets the integration only through a private file the relay writes, never through argv.

## Decisions

- **User direction:** Direct SSH hooks are enabled when available, not gated on S4 acceptance. S4 evidence is still recorded.
- **One runtime.** The relay reuses `terminal_hook_remote` (hook owner, launch broker, integration files, reducer). No second implementation.
- **No credentials in argv or the displayed command.** Other users on a shared host can read the process list. The relay writes a 0600 env file under its owner-only runtime directory. The pane is told only that file's path, which is not a secret, and loads it in the login shell.
- **No dotfile edits, no SSH config changes, no auto-install during ordinary launch.** Installation goes through explicit Install / Update / Disable / Remove actions and the existing deployment staging, with digest verification and rollback to the last compatible version.
- **Fail open.** A missing helper, failed relay, refused negotiation or unsupported shell leaves the ordinary login terminal and the existing manual completion marker unchanged, with a visible reason.

## Steps

1. **Relay core (Rust, `bigbud-remote-agent --terminal-hook-relay`).** A stdio JSON-lines protocol:
   - **Requests:** `hello {version}`, `pane {id, files}` returns `{envFile}`, `release {id}`.
   - **Events:** `status {id, launch, revision, state, completedTurn, provider}`.
   - **Limits:** bounded lines and pane count. Shares the remote runtime through a pluggable status sink, and exits when stdin closes.
2. **Shell loading.** The pane must load the env file without argv secrets. The preferred route is a pinned remote command that sources the file path. Qualify this per shell with `PermitUserEnvironment`-free hosts. The fallback is a one-time `.bigbud` loader sourced from the integration's ZDOTDIR or PROMPT_COMMAND chain, which needs no dotfile edits because the loader path is the integration directory itself. Record the observed shells.
3. **Owner integration (Rust SSH owner).**
   - **Relay channel:** open the relay on the pinned route as a dedicated exec channel without a PTY.
   - **Negotiation:** check that the helper and relay agree on protocol version, host and account, lease birth generation, and owner epoch.
   - **Pane binding:** bind each terminal reservation to a relay pane, and release it on lease exit.
   - **Reconnect:** a replaced helper, lease or owner is a new epoch. Reattach only with a fresh snapshot cut.
4. **Server integration.** Forward relay status for the owner's pane generation into the same `attachRemoteAgentStatus` path as remote-agent terminals, then **Needs you** and the completion toast. Add the helper state to Settings › Remote: available, update required, disabled, degraded.
5. **Install lifecycle.** Use deployment staging for the helper:
   - **Install:** stage, verify the digest, probe, then activate.
   - **Version pinning:** keep the last compatible version, and pin live relays until they exit.
   - **Disable and remove:** disable revokes observation only; remove drains references first.
6. **Qualification (final phase, user-run).** Run Claude live on a Direct SSH host:
   - **Toast:** one exact-pane toast, including with a missing title and with the app hidden.
   - **Reconnect:** disconnect and reconnect without a duplicate toast.
   - **Isolation:** two hosts with identical paths.
   - **Failures:** missing helper, broken relay, helper replacement.

## Validation

- Rust relay tests: protocol bounds, pane isolation, env file permissions and content, release, status framing, stdin close.
- Owner tests with a fake relay (stdio pipes): negotiation refusal, epoch change, lease exit release.
- Server tests: status routing for Direct SSH panes, legacy path unchanged without a relay.

## Risks

- Shell loading without argv or dotfile changes is the main unknown. If no qualified route exists for a shell, that shell stays completion-marker-only.
- Shared hosts: the runtime directory and env file are owner-only, and token values never appear in argv, logs or the wire.
