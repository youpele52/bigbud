# Direct SSH terminal hook relay: SSH owner operation

- **Status:** Implemented (uncommitted) on `feat/terminal-agent-hooks`, decision A. Code and plan checks are green; live qualification is user-run in the final phase. See section 11.
- **Created:** 2026-12-01 22:30 CET
- **Last modified:** 2026-12-01 (implementation status added)
- **Project root:** `~/DevWorld/bigbud`
- **Inspected:** branch `feat/ssh-rust-only` at `96fe67dc2b`, with 133 uncommitted or untracked paths (transfer work in progress). The hook relay code lives on `feat/terminal-agent-hooks` (worktree `~/DevWorld/bigbud-terminal-hooks`, merge commit `fbecb2a4c8`), which already contains this branch.
- **Related plans:**
  - [Rust terminal agent hooks](2026-11-30-rust-terminal-agent-hooks-plan.md), Phase 3 item 2, on the hooks branch.
  - [Direct SSH terminal agent hooks](2026-12-01-direct-ssh-terminal-agent-hooks-plan.md), on the hooks branch.
  - [Rust SSH finish line](2026-11-25-rust-ssh-ownership-finish-line-plan.md#what-remains-for-s4).

## 1. Goal and definition of done

Let a Direct SSH terminal report provider status (**Working**, **Needs approval**, **Turn finished**) and raise the same exact-pane completion toast as local and remote-agent terminals. Do this through one new, owner-compiled SSH owner lease that runs the already-built relay (`bigbud-remote-agent --terminal-hook-relay`) on the target host.

Done when:

1. A `TerminalHookRelay` lease (open/status/close) exists in the ssh-owner protocol. It is admitted per target and generation, compiled entirely by the owner (program, argv, environment), and listed in the production admission allowlist and the structural checker's reviewed allowlist.
2. The owner starts the relay on the pinned route over a no-PTY channel from the managed agent binary `$HOME/.bigbud/agent/bin/current`. It negotiates `{"op":"hello","version":1}` and closes the lease on version mismatch, host or account change, owner epoch change, or channel loss.
3. When hooks are on and a relay lease is live, Direct SSH login terminals register a relay pane before launch. The login command gains one positional argument, the env file path, which its script sources only if the file is readable and owned by the user. No credential or token appears in argv, the displayed command, logs or the wire.
4. Relay `status` events reach the server and enter the existing `attachRemoteAgentStatus` path (`apps/server/src/terminal/Layers/Manager.agentHooks.remote.ts`) for the exact pane generation. Toasts appear once, and nothing replays on reconnect.
5. Without a relay (no managed agent, an old agent, refused or failed), the login terminal is byte-for-byte unchanged, Settings › Remote shows the reason, and the legacy completion marker still works.
6. S4 evidence is updated: structural allowlist row, cutover trace, and the S4 accepted record capability list.

## 2. Background and evidence

- Remote-agent terminals already run hooks beside the PTY (`terminal.agent-status` 1.0, frame 180). Direct SSH panes have no bigbud process remotely: the owner runs a local `ssh -tt` child in a PTY (`crates/bigbud-ssh-owner/src/bin/ssh_owner/transport/terminal.rs`, `open_login_terminal`).
- The login command is `/bin/sh -c <script> sh <cwd> <shell>` (`login_command`, same file). Adding a fourth positional argument keeps the script fixed and owner-compiled.
- The relay is built and tested on the hooks branch (`crates/bigbud-remote-agent/src/terminal_hook_relay.rs`):
  - **Protocol:** JSON lines, `hello`, `pane {id, files}` returning `envFile`, `release`, and unsolicited `status`.
  - **Env file:** owner-only, under `/tmp/bbh-<uid>-<pid>`, in `export KEY='value'` form.
  - **Lifetime:** exits when stdin closes and removes its files.
- The managed agent binary path and checks come from the owner's agent recipe (`owner_agent_proxy/agent_action/recipe.rs`, `binary="$HOME/.bigbud/agent/bin/current"`). No new deployment is needed. An agent without `--terminal-hook-relay` fails the hello and the lease reports `update-required`.
- The structurally closest precedent for an owner-compiled long-lived per-target lease is the Git upload lease (`git_upload_open`/`status`/`close`, frames 77–79): `owner/git_upload.rs`, `owner/admission.rs`, `owner/dispatch.rs`, `owner/master_budget.rs`, and on the server `apps/server/src/ssh/sshOwnerClient.codec.gitUpload.ts`, `sshOwnerClient.client.productionProxy.ts`, `sshOwnerClient.client.requestPolicy.ts`, `sshOwnerClient.client.expectedOutcome.ts`.
- S4 gating: the structural checker (`protocol/ssh-owner/release-evidence/structural/`, `allowlist.json`, `rules.ts`) and the S4 accepted record must list every production verb. A new verb therefore changes S4 evidence.

## 3. Plan assumptions

| Assumption                                                                                                                   | Evidence                                                                             | Verify by                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Sourcing a file from the fixed login script before `exec` of the login shell preserves login semantics (rc files, `$SHELL`). | The script already ends by handing off to the login shell; `export` survives `exec`. | Owner test with a fixture shell; manual zsh, bash and fish check in final qualification. |
| A no-PTY exec channel on the pinned route can stay open for the terminal's life within the master budget.                    | Git upload and provider leases hold long-lived channels per target.                  | `master_budget` tests with one relay lease per target.                                   |
| The managed agent on Direct SSH hosts is upgraded through the existing install flow.                                         | `agent_action` INSTALL recipe and remote-agent install plan.                         | Lease status `update-required` when the hello fails.                                     |

## 4. Scope

**In scope:**

- **Protocol:** the `TerminalHookRelay` open/status/close verbs.
- **Owner:** lease and admission, relay channel, pane registration, env file argument in `login_command`, and event forwarding.
- **Server:** the codec and client, routing into `attachRemoteAgentStatus`, and the Settings › Remote state.
- **S4 evidence:** the updates listed in step 7.

**Out of scope:**

- New deployment staging for a separate helper.
- Windows and restricted hosts, which stay capability-gated.
- OSC 7501.
- Title lookup on Direct SSH (the normal fallback is used).

**Must not change:**

- Login terminals when hooks are off or no relay exists.
- The existing verbs and their wire numbers.
- The S4 structural rules for other verbs.
- The legacy manual completion marker.

## 5. Repository findings

- **Owner verbs:** add the verbs next to the Git upload lease in `protocol/ssh-owner/v1.proto`, choosing new field numbers from an unused range after re-checking the file. The new `v1.terminal_hook.proto` mirrors `v1.workspace_git.proto`.
- **Lease pattern to reuse:** follow `owner/git_upload.rs`. It covers per-target lease registry, generation fencing, a single live lease per target, close on owner retirement, and a typed error mapping.
- **Transport:** add `Transport::open_hook_relay()` beside `open_login_terminal`, using `pinned_ssh("-T")` plus `revalidate_policy()`, with a fixed remote script that resolves and checks the managed binary like the agent recipe, then `exec "$binary" --terminal-hook-relay`.
- **Terminal binding:** the terminal reservation path that calls `open_login_terminal` gains an optional relay pane registration, `pane {id: <lease birth generation>, files}`, and passes the returned `envFile` to `login_command`. Release the pane on lease exit.
- **Server:** extend the `sshOwnerClient` codec and request policy like `gitUpload`. Feed relay `status` events into a `PtyProcess.onAgentStatus`-compatible source for Direct SSH panes, so `Manager.agentHooks.remote.ts` handles them unchanged. The hook files come from `remoteAgentHookFiles()` (`apps/server/src/terminal/shellIntegration/shellIntegration.ts`).

## 6. Implementation steps

1. **Wire contract.** Add `v1.terminal_hook.proto` with:
   - `TerminalHookRelayOpen {target, generation}` and `TerminalHookRelayLease {lease_id}`.
   - `TerminalHookRelayPane {lease_id, pane_id, files[]}`.
   - `TerminalHookRelayEvent {pane_id, launch, revision, state, completed_turn, provider}`.
   - Typed errors `not-installed`, `update-required`, `refused` and `lost`.

   Register the verbs in `v1.proto` and the golden cases (`protocol/ssh-owner/v1.golden.*`).

2. **Owner transport.** `open_hook_relay` with a fixed, quoted remote script. Bounded stdout line reader (256 KiB) and stderr discarded. Kill and reap on close.
3. **Owner lease.** Lease registry, admission (`owner/admission.rs`) and dispatch (`owner/dispatch.rs`), with `master_budget` accounting. Hello negotiation, and close on version, host or account, or epoch change, or on channel loss.
4. **Terminal binding.** Before `open_login_terminal`, when a live relay lease exists for the target and the request carries hook files, register the pane and append `envFile` as the fourth positional argument. The script runs `[ -n "$3" ] && [ -O "$3" ] && [ -r "$3" ] && . "$3"`; argument numbering follows the actual script. Release the pane when the lease exits. Any failure leaves the command unchanged.
5. **Event forwarding.** The owner forwards relay `status` lines as typed events on the lease stream, never raw JSON.
6. **Server.**
   - **Codec and client:** add the client methods, following `gitUpload`.
   - **Lifecycle:** open the relay lease per Direct SSH target when hooks are enabled, and close it when they're disabled or the target is retired.
   - **Routing:** map events to the terminal session by pane id and runtime generation, then feed them to `attachRemoteAgentStatus`.
   - **Settings:** show the relay state in Settings › Remote.
7. **S4 evidence.**
   - **Structural allowlist:** add a row plus a negative fixture to `release-evidence/structural/allowlist.json` and its rules.
   - **Ledger:** record it in the S0 ledger.
   - **Accepted record:** add the capability to the S4 accepted record draft.

## 7. Validation plan

- **Rust, `bigbud-ssh-owner`:**
  - `cargo test --locked -p bigbud-ssh-owner <filter>` for lease admission, generation fencing, hello mismatch and lease close.
  - Pane registration and argv are free of secrets: assert the token is absent from every argument.
  - A fixture relay over pipes.
  - `cargo clippy --locked -p bigbud-ssh-owner --all-targets -- -D warnings`.
- **Rust, `bigbud-remote-agent`:** existing relay tests, `terminal_hook_re`.
- **Structural checker:** `bun run` the structural `check.ts` tests (`check.test.ts`) with the new allowlist row and its negative fixture.
- **Server:**
  - Focused Vitest for the codec round trip and golden cases.
  - Direct SSH routing into `attachRemoteAgentStatus`.
  - The unchanged login command without a relay.
  - The server typecheck.
- **Final qualification (user-run):** live Claude on a Direct SSH host:
  - **Toast:** one toast on the exact pane.
  - **Reconnect:** no duplicate after reconnecting.
  - **Isolation:** two hosts with the same paths.
  - **Failures:** missing or old agent; killing the relay mid-turn degrades to unknown with no toast.

## 8. Risks and rollout

- **S4 impact:** a new production verb changes the structural allowlist and the accepted-record capabilities. Mitigation: land it as one reviewed change set with its evidence updates (see the decision below).
- **Shared hosts:** the env file and runtime directory are owner-only (`0600`/`0700`), the path is not secret, and tokens never appear in argv. Review symlink handling: the script checks `-O` (owned by the user) before sourcing.
- **Login semantics:** sourcing happens before `exec`, and a missing file is skipped. Roll back by closing the relay lease; terminals launch exactly as before.
- **Version skew:** an old managed agent fails the hello and reports `update-required`; nothing else changes.

## 9. Plan validity

Valid for `feat/ssh-rust-only` at `96fe67dc2b` with the inspected working tree. Revalidate if the following change:

- the `login_command` script;
- free field numbers in `v1.proto`;
- the structural checker rules;
- the managed agent install layout;
- the relay protocol version (`VERSION = 1`).

## 10. Handoff notes

- **Order:** steps 1 → 2 → 3 → 5 → 4 → 6 → 7. Get the relay lease working before touching the login command.
- **Settled:**
  - Reuse the managed agent binary; no new deployment.
  - No credentials in argv.
  - Relay protocol v1 as built.
  - Status enters the existing remote-agent routing.
  - Fail open.
- **Decided:** **A**, land the verb now and update S4 evidence in the same change set (the user asked to implement this plan). Option B, landing after S4 acceptance, was the earlier recommendation.

## 11. Implementation status (1 December 2026)

All changes are in the worktree `~/DevWorld/bigbud-terminal-hooks` (branch `feat/terminal-agent-hooks`), uncommitted. Nothing was committed or pushed.

**Deviations from the plan:**

- **The owner relays bytes instead of typed events (steps 1 and 5).** The relay lease reuses the U15 Git upload byte channel: a private owner-made socket proxies the relay's stdio, and the server speaks the relay's JSON lines. The owner never parses relay output, so the owner wire carries no relay JSON, and the owner needs no second parser. As a result, `TerminalHookRelayPane` and `TerminalHookRelayEvent` do not exist. Typed failures are the lease phase plus the relay exit code: 12 means not installed, a hello mismatch means update required.
- **The server registers panes (step 4).** The server registers each pane with the relay and passes the returned env file in `PrepareTerminal.hook_env_file` (field 7). The owner validates the path, which must be absolute, normalized and plain characters (at most 1 KiB, production only), and passes it to `login_command` as `$3`. The wrapper sources the file only if it is a regular file owned by and readable to the user. Without a file, the login command is byte-for-byte the previous one (tested).
- **No structural allowlist row (step 7).** The checker finds nothing in the relay client, so an unused row would weaken the allowlist. A clean fixture and a negative fixture (a TypeScript-launched `ssh` relay is flagged) were added instead.
- **Hello and loss handling.** Hello negotiation and loss handling live in the server relay manager. Close on host or account change and on epoch change comes from the target lanes: revoke reaps the lease.
- **Recovered panes have no hooks.** A pane recovered after a backend restart reattaches without hooks. Its relay pane was released with the old backend, and new panes get hooks again.

**Checks run (all focused):**

| Check                                                                                                                                                                                              | Result                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cargo test --locked -p bigbud-ssh-owner`                                                                                                                                                          | 797 + 72 + 9 + 2 passed (relay lease admission, token and target scope, env-file operands, wrapper sourcing)                                                                            |
| `cargo clippy --locked -p bigbud-ssh-owner --all-targets -- -D warnings`, `cargo fmt --check`                                                                                                      | clean                                                                                                                                                                                   |
| `cargo test --locked -p bigbud-remote-agent terminal_hook_re`                                                                                                                                      | 4 passed                                                                                                                                                                                |
| Protocol goldens (TS)                                                                                                                                                                              | 12 passed                                                                                                                                                                               |
| `verify-rust` `goldens` and `grant_admission`                                                                                                                                                      | 3 + 11 passed in a scratch copy. The real checkout fails to compile on two pre-existing `transfer_stage` initializers from the SSH branch (`workspace_vectors.rs`), outside this scope. |
| Structural checker tests; checker run on the 17 changed server files                                                                                                                               | 47 passed; 0 findings                                                                                                                                                                   |
| Server typecheck; web typecheck; contracts typecheck                                                                                                                                               | clean                                                                                                                                                                                   |
| Focused Vitest (relay codec, relay manager, Direct SSH spawn hooks, terminal-host, production terminal, terminal adapter, remote status routing, ws terminal handlers, web settings logic and rpc) | all passed                                                                                                                                                                              |
| `src/ssh` directory run                                                                                                                                                                            | 655 passed, 1 failed: `sshOwner.productionClient.spawn.test.ts`, a 1 s startup-timeout test that passes alone and does not touch this code                                              |
| oxfmt and oxlint on the 40 changed TS files; line counts                                                                                                                                           | clean; every changed code file is at most 400 lines                                                                                                                                     |

**Remaining (user-run, final phase):** live Claude on a Direct SSH host (one toast on the exact pane, no duplicate after reconnect, two hosts with the same paths, and missing-agent, old-agent and killed-relay cases), plus Settings › Remote readings.
