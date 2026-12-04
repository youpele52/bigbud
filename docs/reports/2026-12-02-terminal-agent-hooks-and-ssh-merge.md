# Terminal agent hooks, Direct SSH relay and SSH-branch merge

**Date:** 2 December 2026
**Author:** Claude Code (implementer agent), for Youpele Michael
**Purpose:** a handoff record that lets another agent audit this work or continue it.

## 1. Where things are

| Item               | Value                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Integration branch | `feat/ssh-rust-terminal-hooks` in `~/DevWorld/bigbud` (main checkout). Integration merge `b5311866f0`, followed by the follow-up commits in section 7  |
| Built from         | `feat/ssh-rust-only` at `2816cef855`, then a `--no-ff` merge of `feat/terminal-agent-hooks` at `93e013ccd2`                                            |
| Hook work branch   | `feat/terminal-agent-hooks` in worktree `~/DevWorld/bigbud-terminal-hooks` (still present, clean)                                                      |
| Hook commits       | `74a550bb1e` (pre-merge snapshot), `fbecb2a4c8` (first SSH merge), `750ac8fd18` (Direct SSH relay, Windows, settings), `93e013ccd2` (second SSH merge) |
| Pushed             | Nothing. No tag and no release build.                                                                                                                  |
| Uncommitted        | Nothing. The plugin formatting, the Git panel check marks and this report were committed after the merge.                                              |
| Backups            | `~/DevWorld/bigbud-evidence/terminal-hooks-premerge-20261201-211013.*` and `terminal-hooks-premerge2-20261202-105531/`                                 |

All commits are authored by the configured git user, with no Claude attribution.

## 2. Plans this implements

- [Rust terminal agent hooks plan](../plans/2026-11-30-rust-terminal-agent-hooks-plan.md) (main plan: phases, provider table and status) and its [qualification](../plans/2026-11-30-rust-terminal-agent-hooks-qualification.md) (Phase 0 evidence).
- [Direct SSH terminal agent hooks](../plans/2026-12-01-direct-ssh-terminal-agent-hooks-plan.md) (the relay design).
- [Direct SSH terminal hook relay: SSH owner operation](../plans/2026-12-01-direct-ssh-terminal-hook-relay-owner-plan.md). Section 11 records implementation status and deviations.
- The S0 ledger entry "Direct SSH terminal hook relay (1 December 2026)" in [the S0 ledger](../plans/2026-11-22-rust-ssh-ownership-s0-ledger.md).

User decisions recorded along the way:

- Most logic is in Rust.
- Windows is included and uses AF_UNIX sockets.
- Remote-agent terminals came first, then Direct SSH.
- herdr was skipped: it uses in-band OSC 7501, not provider hooks.
- Approvals move the thread to Needs you.
- Relay decision A: land the owner verb now and update S4 evidence in the same change set.
- All live and app testing is deferred to a final, user-run phase.

## 3. What was built

### 3.1 Local terminal agent hooks

- **Rust crate `crates/bigbud-terminal-hooks`.**
  - A reducer (`Observation` → `Fact` → `Status`), frames, ingress, and portable local sockets (`local_socket.rs`, `local_socket.private.rs`).
  - The sockets use AF_UNIX via `socket2` on all platforms, with deadline-bounded reads and writes and an owner-only parent directory.
  - `set_timeout` tolerates macOS `EINVAL` once the peer has closed.
- **Producer edge in `crates/bigbud-remote-agent`** (`terminal_hook_*.rs`):
  - launch-scoped overlays for Claude (`--settings`) and Codex (`-c hooks.*` plus `notify`);
  - opt-in installers for Copilot (hooks file) and OpenCode (plugin `terminal_hook_opencode_plugin.js`);
  - the callback, the launcher (exec on Unix, spawn and wait on Windows), the companion control, and the input readers.
- **Provider semantics.** These follow the qualification doc:
  - Claude: `Notification`/`permission_prompt` means approval is needed; a same-prompt `PostToolUse` resolves it.
  - Codex: deduplicated by `turn_id`.
  - Copilot: turns without keys get private `#n` keys.
  - OpenCode: busy then idle means finished.
- **Server.**
  - `TerminalActivity.agentStatus`: in memory, replayed to new subscribers, with a server-wide revision sequence.
  - The completion path into Needs you, the approval attention table (migration `192_TerminalAgentApproval`, numbered after the SSH branch's 188–191), and the organizer and quiescence SQL in `organizationFacts.query.ts` and `ProjectionThreads.quiescence.ts`.
- **Windows.** `shellIntegration.powershell.ts` (a `bigbud.ps1` wrapper plus `-NoExit -Command` arguments). The Windows early returns in the terminal manager were removed.
- **Web.**
  - The terminal status label and sidebar indicator.
  - Finished-terminal notifications (`apps/web/src/notifications/terminalFinished*`).
  - Settings › hooks (`TerminalAgentHooksSettings*`) and the `terminal.agentHookInstall` RPC.

### 3.2 Remote-agent terminals

- **Protocol.**
  - `PtyCreateRequest.agent_hooks` (field 30).
  - The `TerminalAgentStatus` frame (180) and the `terminal.agent-status` capability, in `protocol/remote-agent/`.
- **Agent side.** Hooks run beside the PTY on the host.
- **Server.** `remoteAgentPtyClient` emits `onAgentStatus`, and `Manager.agentHooks.remote.ts` (`attachRemoteAgentStatus`) routes it to the exact pane generation, deduplicating completions.

### 3.3 Direct SSH relay (the owner plan)

- **Agent relay.** `bigbud-remote-agent --terminal-hook-relay` (`terminal_hook_relay.rs`) speaks JSON lines on stdin/stdout:
  - requests: `hello`, `pane {id, files}` (replies with `envFile`) and `release`;
  - unsolicited `status` events;
  - each pane gets an owner-only env file of `export KEY='value'` lines.
- **SSH owner (Rust).**
  - **Protocol.** `protocol/ssh-owner/v1.terminal_hook.proto` defines the relay messages. They are Request 230–232 (`terminal_hook_relay_open/status/close`) and Reply 121, plus `PrepareTerminal.hook_env_file = 7`.
  - **Lease.** `owner/terminal_hook_relay.rs` runs one fixed script that execs `$HOME/.bigbud/agent/bin/current --terminal-hook-relay`; exit 12 means no agent is installed. It uses `pinned_git_upload_ssh` and the Git upload byte channel. `owner_git_upload::run` was refactored into `run_until(..., stream_deadline: Option<Duration>)`, and the relay runs with no deadline.
  - **Wiring.** There is one lease per target in `Lanes`, reaped on revoke and counted in `master_sessions`. It is wired into `dispatch.rs`, `dispatch.scope.rs`, `admission.rs` (`production_verb`, macOS and Linux only), `master_budget.rs` and `owner_grants.consumed.rs` (Status is Fenced, Close is Teardown).
  - **Login wrapper.** `transport/terminal.rs` `login_command` adds `$3` only when an env file is given, and sources it only if it is a regular file owned by and readable to the user. Without one, the command is byte-for-byte the old one, and a test asserts this.
  - **Validation.** `owner/terminal.rs` `valid_hook_env_file` accepts only an absolute, normalized path of `[A-Za-z0-9/._-]`, at most 1 KiB, on production targets.
- **Server.**
  - **Codec.** `sshOwnerClient.codec.terminalHookRelay.ts`, routed through the Git lease codec. The dispatch tables (`codec.ts`, `codec.outcome.ts`, `client.expectedOutcome.ts`, `client.requestPolicy.ts`, `client.session.targetGate.codes.ts`) are updated, and the client methods are in `client.productionProxy.ts`, queued like Git upload.
  - **Relay manager.** `sshOwnerProductionTerminalHooks.ts`, `.channel.ts` (JSON lines, 10 s request deadline, 256 KiB lines) and `.state.ts` (per-host state for Settings). There is one relay per target: it opens on the first hooked pane and closes with the last. A lost relay degrades open panes to `unknown` without raising a completion toast.
  - **Spawn wiring.** `localTerminalHost.directSsh.owner{,.lifecycle,.port}.ts` registers the pane, passes `hookEnvFile`, exposes `onAgentStatus` and releases the pane when the terminal exits. Any failure means no hooks, never no terminal.
  - **RPC.** `terminal.agentHookRelays` (contract in `packages/contracts/src/workspace/terminal.agentHooks.ts`).
- **Web.** `RemoteTerminalHooksSection{,.logic}.tsx` in Settings › Remote, with one row per host: on, not installed, update required, unavailable or lost.
- **Goldens.** `v1.golden.terminalHookRelay.ts` and `verify-rust/tests/support/terminal_hook_relay_vectors.rs` add frames and grant digests. The verb list is updated, and `verify-rust` `workspace_vectors.rs` was fixed for `transfer_stage`.
- **S4 structural.** No allowlist row was added, because the checker finds nothing. `release-evidence/structural/check.test.ts` gains a clean fixture and a negative fixture (a TypeScript-launched `ssh` relay is flagged).

## 4. Deviations from the plans

These are also recorded in owner plan section 11:

1. The owner passes relay bytes through instead of parsing typed events, so `TerminalHookRelayPane`/`Event` do not exist. Typed reasons are derived by the server from the lease phase, exit code 12 and the hello reply.
2. The server registers panes, not the owner.
3. Hello and version handling are in the server. Host, account and epoch changes close the lease through `Lanes::revoke`.
4. A pane recovered after a backend restart reattaches without hooks.
5. There is no structural allowlist row (see 3.3).

## 5. Merge method (what to audit)

- **First merge (`fbecb2a4c8`).** It brought in SSH's committed and uncommitted work. Uncommitted SSH files were layered on top and later committed upstream on `feat/ssh-rust-only`.
- **Second merge (`93e013ccd2`).**
  - Before it, 246 SSH-copied files were reset to base. The script compared worktree blobs to every SSH commit's blob.
  - The hook work was then committed (`750ac8fd18`), and the SSH branch was merged.
  - Conflict policy:
    - transfer files: theirs;
    - hook plan and qualification docs: ours (the SSH copies were older originals);
    - code hunks: hook additions kept beside SSH changes;
    - `server.ts` layer wiring: theirs.
- **Integration merge (`b5311866f0`).** It had no conflicts, and no file had changed on both sides since merge base `345ceae3fe`. A 3-way blob check covered all 14,306 paths:
  - the 71 SSH-side files equal the SSH tip;
  - the 227 hook-side files equal the hooks tip;
  - every other file equals the base;
  - 0 mismatches.

Reproduce:

```sh
git merge-base feat/ssh-rust-only feat/terminal-agent-hooks   # 345ceae3fe
git rev-list --count HEAD..feat/ssh-rust-only                  # 0
git rev-list --count HEAD..feat/terminal-agent-hooks           # 0
```

## 6. Verification run on `b5311866f0` (all focused, all passed)

| Check                                                                                                                                                               | Result                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `cargo test --locked -p bigbud-terminal-hooks`                                                                                                                      | 24                         |
| `cargo test --locked -p bigbud-ssh-owner`                                                                                                                           | 797 + 72 + 9 + 2           |
| `cargo test --locked -p bigbud-protocol`                                                                                                                            | all                        |
| `cargo test --locked -p bigbud-remote-agent terminal_hook` / `transfer`                                                                                             | 29 + 19 / 49               |
| `cargo clippy --locked -p bigbud-ssh-owner -p bigbud-terminal-hooks -p bigbud-remote-agent --all-targets -- -D warnings`                                            | clean                      |
| `verify-rust` `--test goldens --test grant_admission`                                                                                                               | 3 + 11                     |
| `bun run vitest run --config protocol/ssh-owner/vitest.config.ts protocol/ssh-owner/`                                                                               | 12                         |
| Structural checker tests                                                                                                                                            | 47                         |
| Server: `src/terminal/agentHooks`, `shellIntegration`, `Manager.agentHooks`, `TerminalActivity`, `remoteAgentProtocol`, `remoteAgentPtyClient`, `src/terminal-host` | 381                        |
| Server: `src/ssh/`, `src/transfer/`                                                                                                                                 | 773                        |
| Web: `notifications/terminalFinished`, hook settings, `components/transfers`, `src/rpc/`                                                                            | 316                        |
| Typecheck for contracts, server, web, desktop (`NODE_OPTIONS=--max-old-space-size=12288` for server)                                                                | clean                      |
| oxlint (185 TS files), oxfmt (198 files), rustfmt (83 files), 400-line limit on all 294 merged files                                                                | clean after the plugin fix |

**Not run:** workspace or repository-wide suites, and `cargo fmt --all`. Both need user approval under `AGENTS.md`.

**Known flake:** `apps/server/src/ssh/sshOwner.productionClient.spawn.test.ts` has a 1 s startup timeout that occasionally fails under load and passes on rerun. It is unrelated to this work.

## 7. Open items

1. **Follow-up commits after the merge (done).** Three commits follow the merge:
   - **OpenCode plugin formatting:** oxfmt only. The installer compares the template byte for byte, but hooks are unreleased, so no installed copy is affected. Installer tests pass (3).
   - **Git panel check marks:** the worktree and branch menus show a leading check for the current entry, like the repository menu. Covered by browser tests (`WorktreeToolbarPicker.browser.tsx` and `BranchToolbarBranchSelector.browser.tsx`, 21 tests including the panel).
   - **This report.**
2. **Live qualification** (user-run final phase). None of these has been run on real hosts:
   - local Claude, Codex, Copilot and OpenCode;
   - remote-agent panes;
   - Direct SSH: one toast per pane, no duplicate after reconnect, two hosts with the same paths, missing or old agent, killed relay, and the Settings readings;
   - Windows (pwsh, AF_UNIX, the launcher);
   - a packaged app build;
   - migration 192 on a real database.

   So far Claude has been verified end to end only against a mock API (see the qualification doc).

3. **Known limitations.**
   - Claude: deny with Esc emits no hook, so Needs approval persists until the next prompt.
   - Parallel tool calls can clear an approval early.
   - Recovered Direct SSH panes have no hooks.
4. **S4 evidence inputs (draft, not acceptance).** The merged wire adds SSH-owner Requests 230/231/232 (relay open/status/close), Reply 121, and `PrepareTerminal.hook_env_file = 7`. Managed terminals use `PtyCreateRequest.agent_hooks = 30`, status Frame 180, and the `terminal.agent-status` capability. The Direct SSH lease is per target and generation, available on macOS/Linux owners; Windows local hooks do not imply Windows relay support. An accepted record still needs reviewer-frozen scope, exact build and artifact identities, Windows credential outcomes, session/grant limits, cutover traces, and passing forward/rollback evidence. See [the rollback floor constraint](../plans/2026-11-25-rust-ssh-ownership-finish-line-plan.md#what-remains-for-s4).
5. **Manual marker regression (verified).** The focused Direct SSH pane test verifies that a manual completion marker still works without structured ownership and is suppressed when a structured launch owns the pane.
6. **Windows cross-check (verified).** `cargo check --locked -p bigbud-remote-agent --target x86_64-pc-windows-msvc` now passes with Unix-only transfer code gated out. This is a compilation result, not a native Windows or packaged PowerShell run.
7. **Cleanup.** If the user approves, remove the worktree `~/DevWorld/bigbud-terminal-hooks` and the `feat/terminal-agent-hooks` branch. Everything is contained in `feat/ssh-rust-terminal-hooks`.
8. **Release.** No beta was built. Per the user's sequence, the user tests locally, fixes follow, and then `v0.4.1-beta.3` ships on macOS, Windows and CachyOS.

## 8. How to continue

- Start with owner plan section 11 and this report's section 7.
- Run checks only per `AGENTS.md`:
  - focused paths only;
  - never `bun test`;
  - ask before any full-suite or workspace-wide check, commit or push.
- Use explicit file lists for oxfmt. An empty list formats the whole repository.
- To audit the relay end to end, read these in order:
  1. `crates/bigbud-ssh-owner/src/bin/ssh_owner/owner/terminal_hook_relay.rs`
  2. `.../transport/terminal.rs`
  3. `apps/server/src/ssh/sshOwnerProductionTerminalHooks.ts`
  4. `apps/server/src/terminal-host/localTerminalHost.directSsh.owner.ts`
  5. `apps/server/src/terminal/Layers/Manager.agentHooks.remote.ts`
