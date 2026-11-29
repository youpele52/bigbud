# SSH owner connection states plan (Zed-style)

> **Status: Implemented** (28 November 2026). Phases 1–7 landed from `0702be5771` to `5a76d1ca31` (including the Rust per-host isolation and fence recovery in `e535230586`, server states in `240055d081`, web sign-in prompts in `0988763453` and VM scenarios in `d7b5cfff25`); host and VM runs are recorded under Progress.

**Date:** 27 November 2026
**Branch:** `feat/ssh-rust-only`
**Goal:** Every SSH target has one explicit connection state. Requests never fail because a
connection is starting, busy or reconnecting: they wait in a buffer and run once the target is
ready. A target that cannot connect fails once, with one clear message.

## Why

After the Rust-only cutover, concurrent work on one target (Git status, terminals, provider and
OpenCode tools, checks) races the SSH owner. Recent symptoms in dev: `operationDenied` (busy pipe
refused), `workspacePathDenied` and `invalidOperands` after an owner respawn (bindings not
re-established), a raw `BIGBUD_SSH_OWNER_LOGIN_PTY_READY` marker in terminals, and provider sessions
marked unresumable after transient owner errors. Point fixes moved the failure around. This plan
replaces them with one connection model.

## Reference and licence

The design follows Zed's remote client (`zed-industries/zed`, `crates/remote/src/remote_client.rs`,
and <https://zed.dev/docs/remote-development>). That crate is **GPL-3.0-or-later**; bigbud is
**MIT**. We adopt the design only. **No Zed code is copied or translated line by line.** Implementers
read it for behaviour, then write bigbud code from this plan.

## Design

### 1. Explicit connection state per target

One state machine per SSH target (owner session plus its bindings):

| State                   | Meaning                                                                                                                 | Requests                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `Connecting`            | First connect: owner attach/spawn, auth, bind target, workspace roots and grants, then a ready handshake. Time-limited. | Buffered                       |
| `Connected`             | Ready handshake received; bindings in place.                                                                            | Sent                           |
| `NeedsCredential`       | Auth needs a password, passphrase, keyboard-interactive answer or host trust. One prompt per target.                    | Buffered (bounded wait)        |
| `HeartbeatMissed(n)`    | Pings failing, below the limit.                                                                                         | Sent (they may still succeed)  |
| `Reconnecting(attempt)` | Owner lost, transport lost or heartbeat limit hit. Re-attach or respawn, then re-bind **before** release.               | Buffered                       |
| `Disconnected(reason)`  | Reconnect attempts exhausted, credential refused, or config/trust refusal. Terminal until user action.                  | Fail fast with one typed error |

Public, UI-facing states: `connecting`, `connected`, `needsSignIn`, `reconnecting`, `disconnected`.
Transitions are published as one event stream per target, so the UI shows **one** status per host
(sidebar dot, Settings, thread notice) instead of per-request toasts.

### 2. Requests are buffered, never refused for timing

- Every request gets an id and a one-shot reply slot. The caller awaits the reply.
- While not `Connected`, requests wait in a bounded per-target buffer. Each has its own timeout and
  is cancellable (Effect interruption removes it from the buffer).
- `operationDenied` or "busy" must never reach a caller because of concurrency.

### 3. Concurrency on a connected target

- **Preferred:** multiplex. Several requests in flight on one session, matched by request id. Check
  `protocol/ssh-owner/v1.proto` and the owner dispatcher. If request ids and concurrent requests per
  session exist, or can be added within the plan's wire-number rules, use them.
- **Fallback:** a per-session FIFO scheduler with fairness, so a long terminal or provider exchange
  doesn't starve Git status. Same caller contract as above.
- **Decision (phase 1 survey): FIFO now, multiplexing later.** The v1 owner cannot multiplex.
  `owner/session.rs` `serve_session` reads one frame, dispatches it on `&mut Owner` and writes the
  reply before it reads the next. A request can pause for owner-initiated `storageHydrate` and
  `storageTransition` round-trips on the same pipe, and those frames carry no session-wide
  correlation id. The client pipe has no inbox and matches each frame to the one pending
  exchange. Multiplexing would need a concurrent owner dispatcher and a wire change for
  owner-initiated frames, which is a protocol major change and not cheap within the wire-number
  rules. Implemented instead: `sshOwnerPickerProof.client.session.queue.ts`, a bounded FIFO with
  per-request wait deadlines, abort and typed close. The per-target gate (section 1) keeps a
  target that cannot connect off the shared pipe. Follow-up: per-target owner lanes with request
  ids, so one slow `connect` no longer pauses other targets.
- **Decision update (review round 3, 28 November 2026): per-target isolation on the one pipe.**
  Evidence: the owner serves one attached session at a time (`owner_attachment`: "one local
  dispatcher session at a time"), and `serve_session` dispatches on `&mut Owner` with the bound
  target's transport and lanes swapped into the owner's own fields, so neither a session per
  target (option a) nor request-id multiplexing (option b) is possible without a concurrent owner
  rewrite and a protocol major change. Implemented instead (option c, extended): (1) a host's own
  `outcomeUnknown` no longer closes a multi-target session (the owner fences an uncertain target
  per target); (2) the pipe's "wedged owner" bound is 45 s (60 s for workspace work), above the
  owner's longest chained bound for one request, so one host's slow dial never closes the others;
  (3) when a target starts to reconnect, its queued (unsent) requests are taken back from the
  shared queue and wait at its gate; (4) the owner answers `targetConnecting` (ErrorCode 92) at
  once while a key target's master is still dialling, and the client polls, so a dial never holds
  the owner for its whole 10 s; (5) a key target's master keepalive is 3 s × 2 (a credential
  master keeps 5 s × 3), so requests hung on a silently lost master end within about 6–9 s.
  What remains is one stall on the other hosts, bounded by that keepalive, for requests already
  sent to the lost host when it went silent (measured below).

### 4. Reconnect, ack and replay

- Each request records whether it is **replay-safe** (reads, status, list, stat) or **not**
  (terminal input, Git mutations, writes).
- After a reconnect, re-bind first, then resend buffered requests that were never sent, plus sent
  but unanswered requests that are replay-safe.
- Unanswered non-replay-safe requests fail with a typed `connectionLostNotRetried` error, unless the
  owner can dedupe by request id. A request is never silently run twice.
- Requests carry the owner generation; anything admitted under an old generation is handled by the
  rule above, never sent blindly to the new owner.

### 5. Heartbeat

- A ping every 5 s with a 5 s timeout, skipped when recent traffic already proves the target is
  alive.
- After 5 missed pings, move to `Reconnecting`. Allow at most 3 reconnect attempts, with short
  backoff (0.5 s, 2 s, 5 s), then `Disconnected`.
- A manual **Reconnect** action resets to `Connecting`.

### 6. Startup handshake and marker hygiene

- The first connect and every reconnect end with an explicit ready handshake from the owner session.
  Startup markers such as `BIGBUD_SSH_OWNER_LOGIN_PTY_READY` are consumed by the handshake and never
  forwarded to terminals or logs. Stripping is robust to the marker being split across chunks.

### 7. Consumers

- Git, terminals, provider and OpenCode tools, file ops and verification all go through the
  per-target client. Nothing talks to the owner pipe directly.
- Terminal startup awaits `Connected` (or the sign-in), then starts. It shows one failure with the
  host display name when `Disconnected`.
- Transient owner states (`Reconnecting`, `NeedsCredential`) never mark a provider session as
  permanently unresumable. Only `Disconnected` with a non-transient reason does.
- User-facing errors use plain words and the host display name. Never show "SSH picker proof
  owner", raw codes or raw thread/terminal ids.

## Phases

1. **Survey (read-only):** map the current owner client layers (`apps/server/src/ssh/sshOwnerPickerProof.client.session*.ts`, `sshOwnerPickerProof.pipe.ts`, `sshOwnerProductionClient.ts`, `sshOwnerProductionRespawn.ts`, `sshOwnerProductionComposition.ts`), the owner protocol (`protocol/ssh-owner/v1.proto`) and dispatcher (`crates/bigbud-ssh-owner/.../owner/dispatch*.rs`, per-target lanes). Decide between multiplexing and the FIFO fallback, with evidence.
2. **Connection state machine** (TS server): states, transitions, event stream, buffer, timeouts, cancellation, single-prompt dedupe, re-bind before release. Unit tests.
3. **Scheduling:** multiplexing or fair FIFO. A stress test with about 50 mixed parallel requests on one target: all succeed, in order where required, zero `operationDenied`.
4. **Reconnect, replay and heartbeat:** generation tags, replay-safe classification, ack/resend rules, heartbeat, bounded attempts. Tests for owner loss mid-request (safe vs unsafe), heartbeat miss, and exhausted attempts.
5. **Handshake and marker hygiene:** strip markers, with chunk-split tests.
6. **Consumers and UI:** route all consumers through the client; a single per-host status in the sidebar, Settings and thread notices; terminal startup awaits the state; provider resume rules; plain error mapping.
7. **Verification:** focused server/web/Rust checks; a live run on the OrbStack VM with N parallel threads and terminals, owner kill and network drop, recording state transitions and zero spurious errors.

## Acceptance

- No caller sees `operationDenied`, `invalidOperands` or `workspacePathDenied` caused by timing,
  concurrency or reconnect.
- One sign-in prompt per target per connect, however many requests are waiting.
- Killing the owner or dropping the network mid-work: replay-safe work completes after reconnect.
  Unsafe work fails once with a clear message. Nothing runs twice.
- The UI shows one status per host. Thread and terminal errors name the host, not internal ids.
- Startup markers never appear in terminals.
- All focused checks green; live VM run recorded.

## Constraints

Performance and reliability first; 400-line code files with dot-notation splits; `Effect.fn` naming;
contracts schema-only; focused checks only; Rust builds into a separate `CARGO_TARGET_DIR` while the
dev app runs; value-free diagnostics; no commits without approval.

## Progress (27 November 2026)

### Root causes found in dev (value-free evidence from the server trace and a copy of the state DB)

- `operationDenied`: the session refused any request while another was in flight. That has been
  so since multi-target admission, not since `e853731173`. One owner session serves every target,
  and a terminal polls the owner every 25 ms. A HEAD-vs-fix run of the new stress test showed 72
  of about 120 mixed concurrent requests refused.
- `workspacePathDenied`: every occurrence had a workspace root of `/`. One remote project
  (CAESAR) is rooted at the remote filesystem root, which the owner refuses by design (no root
  grant, no symlinked path). It is not a respawn re-binding problem: production roots and grants
  are per request. **User action:** point that workspace at a project folder.
  **Decision, 28 November 2026 (user: allow `/`):** "using / should be fine, let the error come
  directly from the vps". The remote root `/` is now an admitted SSH workspace root end to end
  (shared rule, dialog, decider, owner, server codecs); only the host's own refusals (missing
  folder, no permission, symlink) surface, in plain text naming the host. The dialog shows the
  amber whole-machine note for `/`, and CAESAR no longer gets the "Choose folder" notice.
  Whole-machine index and search at `/` prune `/proc`, `/sys`, `/dev` and `/run`, skip unreadable
  folders and stop at the owner's capture.
- `invalidOperands`: password targets whose host is a declared SSH alias resolve to an alias
  descriptor (bare alias id), but the bound workspace client only accepted `ssh:<alias>`. The
  structured `ssh:host=<alias>&auth=password…` id was refused before dispatch. Affects ice-2-kg.
- "Cannot be resumed": the remote workspace bridge wraps the owner refusal in a provider process
  error, which was classified `session-dead` (fork only).
- PTY marker: the owner keeps the login witness line in its replay ring (it reads the shell PID
  from it). The server replayed it into the terminal.

### Liveness probe decision (phase 4)

The owner's `sample_health` verb cannot be the production heartbeat. It is a picker lane:
`owner/reconnect.rs` refuses it with `operationDenied` once the target has a master, and it
opens a new SSH child through the owner-level transport, not the per-target lanes. No new
verb was added and no `proof_*` verb was revived. The heartbeat uses the production
`listTerminalShells` verb (U16). It runs `/etc/shells` through a mux session on the target's
existing master (`run_on_master`), is read-only, capped at 4 KiB, and never dials. A missing
or dead master answers with an error, which counts as a miss. Reconnect attempts use a
dialling read instead: `listFolders` of the login folder.

### Phase status (after review round 1)

| Phase                        | Status              | Done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Survey                     | Done                | Decision in section 3: FIFO, because the v1 owner can't multiplex. Root causes as listed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2 State machine              | Done                | `client.session.targetGate.ts` (+ `.codes.ts`, `.wait.ts`). **Ready handshake:** on `idle`, one dedicated dialling read (`listFolders`) with its own 30 s limit. Every caller, the first included, waits behind it. An ordinary refusal reply counts as reachable and publishes `connected`. `targetHostUnresolved` goes straight to `disconnected`. **`needsCredential`:** one caller gets the shared prompt error; the rest wait (bounded, 60 s) at a credential barrier. Sign-in, trust approval or keyboard-interactive success re-runs the handshake and then releases them. An explicit Connect sets `connected`. Inspect verbs never reset the state. **Every wait** is bounded by a 45 s deadline (`connectionTimedOut`), the caller's `AbortSignal` and a 256-waiter cap (`ownerBusy`). A caller is re-checked for abort right before its request starts. **Signals:** bindings carry the caller's signal (`handle.target(descriptor, { signal })`, from the Effect `tryPromise` signal in Git, shell, Files and picker paths) into every gate wait and the queue. **Reconnect loops** carry an epoch, so a reset ends an older loop. A closed session's gates admit nothing (typed, never sent), publish nothing and end their loops. States are published per runtime id (`sshConnectionStates.ts`) through `server.subscribeSshConnectionStates`. |
| 3 Scheduling                 | Done (FIFO + lanes) | Session queue with an interactive lane: terminal input, resize, replay and status have no wait deadline and are served ahead of bulk work, at most 4 in a row while bulk work waits. Terminal output polls treat `ownerBusy` and `connectionTimedOut` as retryable, with backoff up to 2 s, 8 tries. Stress tests: in-process (3 targets, FIFO per target and lane) and live (48 mixed parallel requests, 0 failures).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4 Reconnect/replay/heartbeat | Done                | **Heartbeat:** `listTerminalShells` every 5 s, skipped after recent traffic. The 5 s answer deadline starts at dispatch (a queue `onDispatch` hook). A ping still queued after one interval is withdrawn and not counted. Exactly one ping is outstanding until its request settles. 5 misses → reconnect. **Reconnect:** 3 attempts after 0.5, 2 and 5 s, then `disconnected`. The manual Connect action publishes `connecting`, runs the handshake and publishes the outcome (non-blocking for the RPC). **Replay:** replay-safe reads are an explicit allowlist, Git included (named read actions; a test checks none is a template mutation). A sent read that lost its connection runs once more after the reconnect. Anything else fails once with `connectionLostNotRetried`, or the owner's own typed `outcomeUnknown`. **Owner loss:** a read in flight is marked and runs once on the respawned owner. The request wait, the status window and the loss window are one constant (`SSH_OWNER_RESPAWN_WINDOW_MS`, 60 s) and the wait is cancellable. Re-probes on a new owner are staggered (250 ms) and publish `disconnected` with a reason if they fail.                                                                                                                                                                                           |
| 5 Marker hygiene             | Done                | `sshOwnerTerminalWitness.ts`. Live: the witness is in the raw PTY output and never in the filtered output.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 6 Consumers/UI               | Done (see limits)   | One per-host status through the existing remote-access status (sidebar icon, Settings, thread gate). The disconnected toast is one per host and reason, closes when the host connects, has a Reconnect action, and is skipped while that host's access check or sign-in is pending. There is no toast for `needsCredential`, because the sign-in prompt is the one surface, and its mode and label are kept. The thread failure banner names the host by display name (`ThreadErrorBanner.logic.ts`). SSH workspace roots are normalized on save (trailing `/` trimmed). Non-normalized roots are refused in the dialog and in `project.create`, `project.reconfigure` and `project.meta.update` (`/` was refused too until the 28 November decision above). Only a non-normalized saved root gets the one "Choose folder" notice. Password-alias prompts use the structured id. Owner messages no longer say "SSH owner" where the review listed.                                                                                                                                                                                                                                                                                                                                                                                                            |
| 7 Verification               | Done on host and VM | Real owner (separate target dir) against private loopback sshds in the job temp dir, never `~/.ssh`. Covered: parallel load, a drop and its return, exhausted attempts then manual reconnect, owner kill (typed, unsent), a PTY with `/bin/sh` (output arrives, witness filtered), an unsafe create during a drop (`outcomeUnknown`, 0 files), and an unsafe shell command in flight at owner kill (`connectionLostNotRetried`; it ran remotely exactly once). Linux VM run: see "Phase 7 on a Linux VM" below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Review round 2 corrections

- **No tight retry loop (was critical).** Some handshakes fail without the owner ever answering: refused unsent by a full session queue, withdrawn from the queue, or failing with an untyped error. Such a failure now settles every waiter of that attempt with the error. The target stays idle with a 1 s cooldown that new callers share. Each handshake starts after a macrotask yield. Regression tests use a real saturated queue, an untyped error and a `markUnsent` refusal; each asserts that a timer still fires and that every waiter settles.
- **Handshake timing.** The handshake rides the interactive queue lane. Its 30 s answer deadline starts at dispatch. A handshake still queued after 30 s is withdrawn and counts as unsent, which starts the cooldown and does not blame the host. A superseded attempt aborts its queued request.
- **One deadline per request.** It is fixed at `run()` entry (60 s). Every gate wait and the queue wait get the time that remains of it. The owner's per-exchange reply deadline still applies after dispatch.
- **Signals are required.** `handle.target(descriptor, binding)` no longer compiles without a binding. Every production call site passes the Effect or request signal where one exists. Long-lived lease owners pass `{ signal: undefined }` and say why.
- **Sign-in.**
  - A delivered prompt that is not acted on within 20 s, or whose waiter's wait expires, is delivered again.
  - Only a final keyboard-interactive answer re-runs the handshake.
  - Credential commits count only when they report the credential unlocked.
- **Barrier hand-off.** Replacing a barrier (reset, repair, a new attempt) releases the old waiters at once. An explicit Connect bumps the epoch, which ends any reconnect loop.
- **Heartbeat scope.** A target idle for 10 min is no longer pinged. One idle for 30 min, with no attempt in progress, is forgotten.
- **Owner-loss retry.** A callback is re-run on the next owner only if none of its requests that are unsafe to repeat reached the owner. Bindings record such dispatches.
- **SSH roots are normalized on the server too** (`Normalizer.ts`): trailing slashes are trimmed for SSH targets. **Identity note:** a root stored earlier with a trailing slash (`/srv/app/`) is not rewritten. A new create of `/srv/app` is now a different string from that stored root, so a duplicate check by root sees them as distinct. Moving such a workspace normalizes it.
- **Agent proxy:** the status-skip timestamp is kept per proxy lease.
- **Live tests** kill only their own owner process (by PID and parent), never with a pattern. The burst now includes 6 exclusive file creates and a terminal session.

Limits: toast dedupe is per renderer session. The heartbeat covers targets used since the server
started. The VM run drove the server-level production paths, not the GUI (see below).

### Phase 7 on a Linux VM (27 November 2026)

**Setup.** The initiator was macOS arm64 running a debug `bigbud-ssh-owner --production`, built into
a separate target dir. The target was the OrbStack Debian 13 arm64 VM `bb-ssh-owner-linux-dev`
(OpenSSH 10.0p2). It ran three disposable root-run sshd for a disposable account: one key port, one
`password` port and one passphrase-key port. All three used stock `MaxSessions`/`MaxStartups` and the
default `PerSourcePenalties`. Keys, pins and state lived in the job temp dir, never `~/.ssh`. The
owner ran on the Mac against the VM's real sshd (the production topology), so no Linux namespace was
needed.

**Harness.** The harness is `sshOwnerConnectionStates.vm.{fixture,ops}.ts` and
`.vm.{load,loss,signin}.native.test.ts`, env-gated by `BIGBUD_TEST_SSH_OWNER_VM` and
`BIGBUD_TEST_SSH_OWNER_BIN`. It registers and respawns the owner the way `SshOwnerProductionBootLive`
does, minus the boot gate. It drives the app's consumer paths: the picker folder list and in-app
unlock, Files with owner reattach, the `GitCore` owner, the thread shell runner and the native
terminal port. Descriptors are given directly, so no `~/.ssh` is read. The GUI layer was not driven:
the sidebar, toast and banner rendering of these states still needs a desktop run.

**Network drops.** A hard drop stops sshd and every session under it. A silent loss drops the port's
packets both ways with `tc`, so no RST is sent.

Final run (all green):

| Scenario                                   | Result                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1 16 threads, 8 panes, Git, Files at once | 81/81 ok in 9.9 s. Every thread command ran once, 8/8 files. States: `connecting`, `connected` only.                                                                                                                                                                                                         |
| S2 sshd killed mid-burst, back after 3 s   | The owner fail-closed on a create's `outcomeUnknown`, was respawned in 1.2 s, and the host was `connected` again at 4.7 s. 39/41 ok, reads during the drop 3/3, every command ran once. The 2 failures: the create (`outcomeUnknown`, not created) and new panes opened during the respawn (see open items). |
| S3 silent loss for 20 s                    | Git and file reads ok; the folder list's own `listTimedOut`. The unsafe command ran once. `reconnecting`, then `connected` 0.5 s after the network returned.                                                                                                                                                 |
| S4 owner SIGKILL under load                | Respawned in 1.1 s, `connected` 3.1 s after the kill. Reads 4/4 and 3/3; 8 queued thread commands ran once on the new owner; 4 in-flight ones were typed and ran once. No `ssh` left behind.                                                                                                                 |
| S5 silent loss that outlasts every attempt | `reconnecting` ×3, then `disconnected` at 67 s, never `connected` in between. Requests fail in under 1 ms while disconnected. Manual Reconnect, then all ok.                                                                                                                                                 |
| S6 password and passphrase sign-in         | 12 requests waiting: 1 prompt, 11 ran after sign-in, 1 sshd authentication. A wrong secret gives `credentialRejected`. After a host drop: 1 prompt again, 5/6 ran after it.                                                                                                                                  |

Fixed during the run (focused tests added; each new test fails without its fix):

- **`sessionQuota` read as a lost connection.** The owner allows 4 shell leases per target, and
  sshd's `MaxSessions` gives the same code. Both refuse before anything starts. The gate published
  `reconnecting` and told 12 of 16 thread commands "dropped, not run again", although none had run.
  It is now a capacity refusal: no reconnect, and the request runs again (100 ms doubling to 2 s)
  within its deadline. See `targetGate.codes.ts` `CAPACITY_CODE` and `targetGate.capacity.test.ts`.
- **A fail-closed session never respawned the owner.** `outcomeUnknown` on a mutation, a storage
  failure or a protocol error closes the session. `pipe.close()` fired no lost listener, so the
  handle stayed `open`, the owner exited and nothing respawned. Every host failed `ownerUnavailable`
  until restart. The session's `onLost` now also fires on fail-close (never on detach). See
  `client.session.failClosed.test.ts`.
- **Git and the shells did not wait for a respawned owner.** `productionShellTarget` had no
  reattach, so queued Git status and thread commands failed during a respawn. The new
  `withProductionShellTarget` runs a never-sent request once on the next owner and never repeats a
  sent unsafe one. It is used by the `GitCore` owner, the thread shell runner and the provider
  workspace shell. See `sshShellRunner.production.reattach.test.ts`.
- **A command lost in flight said "No legacy shell was started".** It may have run. It now says to
  check the result (`sshShellRunner.owner.ts`).
- **Several sign-in prompts after a drop.** Requests already past the gate each got
  `credentialRequired` and each carried a prompt (5 for 6). They now wait for an attempt under way,
  or for the caller that carries the prompt. See `targetGate.prompt.test.ts`.
- **Status flapped to `connected` during a silent loss.** The handshake's dialling read times out
  as `listTimedOut`, which the gate took as an answer. The host showed `connected` 5 times in a
  145 s outage and took 145 s to reach `disconnected`. A timed-out dial is now
  `connectionTimedOut` (transport), so it reaches `disconnected` at 67 s. See
  `targetConnection.handshake.test.ts`.

Open items closed (27 November 2026, second Phase 7 lane):

- **Several native terminals per host.** The owner's terminal lane is now a set per target
  (`owner/terminal.set.rs`): each terminal has its own reservation, lease, scope, input cursor and
  SSH session, and closing one never touches another. The bound is per target: 16 live terminals
  plus unexpired reservations (`MAX_TERMINALS`). On a target whose sessions all share one
  authenticated master, terminals also share that master's session budget with every other lease
  (see the review fixes below). Shell leases keep their own cap of 4 per target. A full lane is
  the new typed `terminalLimit` (ErrorCode 56, in T-term's 55–58 range; goldens in TS and
  `verify-rust` updated) and never retried as busy. Tests: `terminal.set.tests.rs` (cap, expiry,
  single use), `production_terminal_tests.rs` (16 per key target, the budget per password target,
  targets independent) and `terminal.multi.tests.rs` (8 real PTYs on one target side by side:
  separate children, input to each, close one, revoke all).
- **Key-auth targets reuse their master.** `credential_route` gave key targets no route, so every
  Git, Files, shell and terminal command dialled and authenticated on its own. A key target's
  verified master is now published like a credential master (`posix_master/production.rs`), bound
  to the host key it verified: a command that reads another pin dials and verifies on its own
  (`MuxPath::get_for`). A mux session the server refuses (`MaxSessions`) falls back to its own
  connection in OpenSSH, which a key target can authenticate; the refusal text
  (`Session open refused by peer`) is now `sessionQuota`, never `authRequired`. Tests:
  `credential.route.tests.rs`, and a host loopback live test
  (`sshOwnerConnectionStates.live.auth.native.test.ts`) that counts sshd's own `Accepted publickey`
  lines for a burst of 36 requests plus 8 concurrent terminals: **2** authentications in this lane,
  **0** after the review's session budget, against **32** with the old routing (same test, mutated
  owner).
- **A pane opened during an owner respawn waits for it.** A new pane holds no lease yet, so its
  reservation and folder probe now use `withOwnerReattach` (bounded by the respawn window and the
  caller's signal), as Files and Git do. The app's lazy terminal composition keeps serving new panes
  while a respawn is under way instead of refusing "not running". Once a pane is reserved it keeps
  host-loss semantics (its reservation lived on the lost owner). Tests:
  `sshOwnerProductionTerminal.respawn.test.ts` (6; each fails without its fix).
- **A folder list during a silent loss waits for the reconnect.** A list's `listTimedOut` counts as
  a lost connection only when the host also fails to answer (see review fix 1); being replay-safe,
  it then waits behind the reconnect barrier and runs again within its deadline. Tests:
  `targetConnection.handshake.test.ts`, `listTimeout.test.ts`.

VM re-run (same VM and topology; a fresh disposable account and key sshd on port 42110, stock
`MaxSessions`/`MaxStartups`/`PerSourcePenalties`; removed afterwards):

| Scenario                                 | Result                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1 16 threads, 8 panes **open together** | 88/88 ok in 5.4 s (was 81/81 in 9.9 s with panes one after another), 4 rounds. 8 panes live at once. **2** sshd authentications per burst (was 73). States `connecting`, `connected` only. |
| S2 sshd killed mid-burst, back after 3 s | 43/44 ok; the 1 is the create's typed `outcomeUnknown`. 2/2 new panes opened during the drop and owner respawn (1.2 s) ok (they failed before). Every command ran at most once.            |
| S3 silent loss for 20 s                  | Reads 3/3 ok, **the folder list included** (was `listTimedOut`), 0.4 s after the network returned. The unsafe command ran once. 2 rounds.                                                  |
| S4 owner SIGKILL under load              | 2/2 panes opened during the respawn (1.2 s) ok (they failed before). Queued commands 8/8 ran once, reads 4/4. 4 rounds.                                                                    |

Rounds 2 and 3 of the S1/S2/S4 loop reused the first round's remote files, so their run-count
checks (not the outcomes) failed; a clean round after resetting the files passed. S5 and S6 were not
re-run (no change in their paths).

Review fixes (27 November 2026, independent review of this lane):

1. **A session failure no longer reaps a published master.** A slow list (`listTimedOut`) or a
   failed agent session used to reap the key master and every terminal, shell and provider on it,
   and open the picker's retry window. Now a published master is reaped only when it is unusable
   (trust or policy changed, or it fails its own control-socket probe; `finish_session` in
   `posix_master.rs`), and a session-only failure opens no retry window (`posix_picker.rs`). In
   TS a caller's `listTimedOut` is a lost connection only if the target is already not `connected`
   or a heartbeat-style ping (`listTerminalShells`, 5 s from dispatch, up to 30 s queued) misses
   (`client.session.listTimeout.ts`). VM R1 (the account's login shell stalls one listing for
   15 s): the list is `listTimedOut`, the pane opened before it still echoes, 0 new
   authentications, states `connecting`, `connected` only (failed before the fix: the gate
   reconnected twice).
2. **Master keepalive.** Mux clients send no keepalive of their own, so every master now runs with
   `ServerAliveInterval=5`, `ServerAliveCountMax=3` (`launch.rs`). VM R2 (silent loss with a
   multiplexed shell lease running): the lease ends after 17.7–18.5 s, against 58.5 s (its own
   60 s bound) with the keepalive removed.
3. **Failure order.** `Host key verification failed` wins over every other text, then sshd's
   `MaxSessions` markers, then `Permission denied (` (a key target's fallback dial), then a mux
   `Session open refused by peer` (`transport/process/failure.rs`, mixed-output unit cases).
4. **One session budget per master** (`owner/master_budget.rs`): sshd's default `MaxSessions` 10
   less 2 for one-shot commands, i.e. 8 long-lived sessions shared by terminals, shell leases,
   providers, OpenCode, Git upload/receive, backend steps and relays, agent control and proxies.
   A shared-master target (password, passphrase, jump route) refuses past it before anything
   starts: a terminal `terminalLimit`, any other lease `sessionQuota` (the client waits for
   capacity within its deadline). A key target never refuses: its terminals past the budget dial
   their own connection. A shared-master target's mux clients carry `ProxyCommand=/usr/bin/false`,
   so a refused or lost mux session fails locally and never dials sshd (no penalties, no bans).
   VM R3 (password host: 6 panes held open, 4 shell commands, Git status, Git inside and a folder
   list at once): all ok, sshd counters unchanged (1 sign-in, 0 failures, 1 connection). Providers
   were not run live (no provider CLI on the disposable account); they are counted in the budget
   by unit test.
5. **Uncertainty per terminal.** A close whose reap is not confirmed fences only that lease (it
   answers only a retried close and keeps its cap slot); the target-wide fence is kept only for an
   open whose child could not be identified (`terminal.multi.tests.rs`).
6. **Idle panes back off.** Output polling stays at 25 ms for 8 empty polls after any output or
   input, then doubles to 400 ms (`terminalAdapter.replay.ts`, `terminalAdapter.idle.test.ts`).
   VM P1, 16 idle panes on one host: 79–81 owner requests/s (534/s at the old fixed cadence), owner
   latency p50 2 ms, max 10–12 ms. (At the old cadence all 16 closes failed host-lost; root cause
   and fix below.)
7. **Credential masters are pin-bound too.** Every published master carries the host key it
   verified, and `credential_route(pin)` requires an exact match (`credential.route.tests.rs`).
8. **Terminal open still waits for the remote login inside the owner's dispatch** (measured, not
   moved: the open reply carries the typed launch failure and the login shell's PID). VM P1, 16
   panes opened at once: open p50 1.0 s, max 1.9 s; owner latency for other requests p50 120–150
   ms, max 1.5–1.7 s while they open.
9. **A full host is the app's terminal-limit dialog.** `terminalLimit` surfaces as
   `sshTerminalLimit: …` and carries the host-limit refusal the terminal manager already turns into
   `TerminalLimitError` (no eviction candidate: "close a terminal, then try again").

VM regression after the fixes: S1 88/88 (8 panes together, 2 authentications), S2 43/44 (the
create's typed `outcomeUnknown`) with 2/2 panes during the drop, S3 reads 3/3 (2 rounds), S4 2/2
panes during the respawn, and the host loopback live tests 5/5.

**Root cause of "16 closes failed host-lost" (27 November 2026).** Reproduced with every
bound-target failure recorded by method and owner code: the replay, status and close requests got
`owner_unavailable` as a _sent_ owner reply within 12 ms, with no owner loss, no session close and no
mux refusal. The owner's grant ledger kept every dispatched request id for the whole owner epoch,
capped at 4096 (`owner_grants.rs`), and answered `owner_unavailable` to every request once full.
Sixteen panes polling at 25 ms (~530 requests/s) filled it in under 10 s; the client reads a sent
`owner_unavailable` on a terminal verb as a lost host. At the idle backoff (~80/s) it would still
fill in under a minute, and a single pane in about a quarter of an hour, after which every request
on every host failed until the owner restarted. **Fix** (`owner_grants.consumed.rs`): high-frequency
verbs whose repeat is harmless or refused by their own operands (terminal status, replay, input
with its sequence, resize, cwd, inspection, shell inventory, system status and lease statuses) are
not recorded; their grant stays single use. Every other id is kept for 10 minutes (far beyond the
15 s grant and 60 s request deadlines; ids are random and never reused) in a ledger of 16 384, and
a full ledger, like too many outstanding grants, is `session_quota` (capacity the client waits
out), never `owner_unavailable`. Low-volume reads such as folder lists keep the strict rule.
Regression tests (`owner_grants.tests.rs`): 20 000 polls dispatch (fails at request 16 384 with
the exemption removed, and at 4 096 before), and a retained id stays refused until its retention
ends. VM: 16 panes printing ~45 KiB/s each for 60 s (33 MB, ~609 requests/s, ~36 000 requests):
0 failures, 16/16 closed, owner latency p50 1 ms, max 17 ms. The old full cadence (25 ms, idle): 626
requests/s, 16/16 closed, 0 failures (was 0/16). S1 and S4 and the host loopback live tests 5/5
pass on the same owner.

Security review hardening of the ledger: a full ledger refuses only new recorded work. Fenced verbs
are never refused for room (terminals keep working), teardown verbs (shutdown, disconnect, close,
cancel) have a 64-id reserve and are still recorded, and a grant refused at consume for room is
spent and its budget released. Fenced ids are kept 60 s (bounded) so a duplicate id is still refused
a new grant; ids are stored as SHA-256 digests; the owner logs a value-free `grant_ledger_high`
record once per crossing of 80 %. Tests in `owner_grants.tests.rs`; VM re-run: 16 output-heavy panes
for 60 s 0 failures and 16/16 closed, S1 88/88.

**Flood gap (fixed, user-approved behaviour).** A flood that outran the 64 KiB per-pane ring
between two polls (`while :; do echo …; done`, several MB/s) ended the pane with "the proof
terminal replay has a gap" (16/16 in the run). An interactive pane now drops the lost output like
a terminal dropping scrollback and keeps running. No protocol change: the owner already answers an
overrun cursor with an explicit gap (`gap`, no chunks, `firstRetainedSequence`), and
`owner_terminal/tests/replay.rs` now pins that (one native read batch past the cursor → gap whose
boundary replays the retained tail). The client (`terminalAdapter.replay.ts`, `.skip.ts`):

- A live poll or a reattach of an interactive pane accepts a well-formed gap (`skipGap`) and
  moves its cursor to `firstRetainedSequence - 1`. A first attach (open), a fixture
  (non-interactive) cut, a foreign lease, a malformed cut and any poll error (owner restart, lost
  lease) still end the pane as before.
- At the jump it drops bytes held across the cut (a split UTF-8 character, a possible witness
  prefix) and writes CAN + SGR 0, which ends any escape or string sequence the lost output left
  open. At most once per second it also writes a dim line on its own row: "[bigbud: some output
  was skipped [N times] - the terminal was producing output faster than it could be shown]". The
  owner's sequences count chunks, not bytes, so the notice reports skips, not KB. The jump is
  reported as one sequenced event; the native-SSH route store never tracked this cursor (its
  `outputSequence` stays 0), and terminal history stores the notice as text.
- Catch-up: a poll that returns ≥ 32 KiB, or a gap, is followed at once by another, up to 4 in a
  row, then one 25 ms pause. Polls never queue behind input, so input order is unchanged.

Tests: `terminalAdapter.skip.test.ts` (cursor jump, notice at a safe boundary, coalescing,
catch-up budget, `skipGap` validation, an interactive pane that floods then takes input and
closes, a foreign lease and a lost owner still failing; the pane test fails without the
`skipGap` wiring). VM (`vm.flood.native.test.ts`, a fresh disposable account and key sshd on
42110, removed afterwards), 16 panes on one host:

| Scenario                               | Result                                                                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-loop `while :; do echo …; done` 20 s | 16/16 alive, 16/16 with notices (19–21 each, ~1/s), 16/16 answered a command after Ctrl-C, 16/16 closed (p50 582 ms), 0 pane errors, 0 failures. 388 MiB shown, 1 059 replays/s, owner p50 1 ms. |
| F-yes `yes \| head -c 50000000`        | 16/16 alive, notices on 16/16 (17–21 each), 16/16 answered, 16/16 closed (p50 564 ms), 0 errors. 384 MiB shown, owner p50 1 ms.                                                                  |
| F-loop without catch-up (baseline)     | Also 16/16 alive, but 57 MiB shown at 405 replays/s: catch-up shows ~5–7× more of the flood.                                                                                                     |
| Regression                             | S1 88/88 (2 authentications, `connecting`/`connected` only); P2 16 output-heavy panes 60 s: 0 failures, 16/16 closed, 621 requests/s.                                                            |

**Attach gap (fixed, 27 November 2026).** A backend restart that reattached a pane whose ring
had already overrun failed the attach, because only live polls skipped. An interactive reattach
now verifies its from-zero cut with `skipGap` too (`terminalAdapter.ts`, `attach`), so the first
drain jumps to `firstRetainedSequence - 1` and writes the same CAN + SGR 0 reset and coalesced dim
notice. That attachment no longer reports `recoveredHistoryFromStart` (the cut is not from birth),
so the terminal manager keeps its local history and marks it unavailable instead of replacing it.
A first attach after open, a fixture (non-interactive) reattach, a foreign lease, a malformed or
inconsistent gap reply and a failed replay (real loss) still fail. Tests:
`terminalAdapter.skip.attach.test.ts` (skip and notice on reattach, cursor `0 → 39 → 40`, no
`recoveredHistoryFromStart`, a gap-free reattach still claims it, an exited pane finishing after
the notice, and the strict cases); its accept cases fail with the `skipGap` wiring removed. Not
re-run on the VM.

Harness note: the key directory and the owner state root must sit under a root-owned chain with a
short path (for example `/private/tmp/…`), or the folder-list master refuses with
`ownerUnavailable` (control socket path cap and trusted parents). Terminals alone do not need it.

Review round 3 fixes (28 November 2026; benchmarked against Zed's remote client design, no
code copied):

1. **The sign-in prompt goes to a user action.** Background callers (heartbeat, owner-respawn
   re-probes, terminal output polls, the system-status and health monitors) run with
   `carriesPrompt: false`: they fail typed and never take the one prompt. The `needsCredential`
   state now carries the prompt message (`prompt`, additive contract field), so the web's access
   gate opens the right dialog (`sshConnectionCheck`, `keepSignInPrompt`).
2. **Provider probe gate:** both acquire loops re-read the target's gate after every wait.
3. **An attempt that never reached the owner settles the status** (`disconnected`,
   `ownerBusy` or its own code) instead of leaving "Connecting…".
4. **A jump host that refuses to forward is `routeUnavailable`.** Each jump leg keeps its own
   diagnostics; "administratively prohibited" from the leg before the refused forward is a route
   refusal (an unreachable destination stays a lost connection), and the classifier puts jump
   refusals before the quota match. VM J1 (jump sshd with `AllowTcpForwarding no`):
   `routeUnavailable` in 180–198 ms and `disconnected` at once (was `transportLost`, three
   reconnects, 8.2 s).
5. **Per-host isolation** (decision in §3). VM I1 (host A silently lost for 20 s while host B
   types every 200 ms and runs Git every 1 s): B 0 errors, echo p50 51 ms, max 7.7 s (one stall
   at the moment A went silent; 16.4 s before the bounded dial and key keepalive), B states only
   `connecting`, `connected`, owner not respawned. VM I2 (A's sshd killed under 8 exclusive
   creates: 5–6 `outcomeUnknown`): B 0 errors, max 253 ms, no reconnect, owner losses 0 (it
   respawned before).
6. **Only the first waiter re-opens an unanswered prompt;** the others time out unsent.
7. **Signals:** the capacity pause, the list-timeout ping and the guarded write's binding follow
   the caller's cancellation.
8. **A lost unsafe request waits at most 10 s** to learn the reconnect's outcome.
9. **Plain messages naming the host** in terminal, shell and native-terminal errors
   (`sshHostLabel`); a wording guard test fails on internal names.
10. **A provider that exits 255 by itself** is a typed provider failure; only SSH's own
    diagnostics make it a lost connection (`provider_exit`).
11. **Owner-wide exhaustion is `ownerCapacity`** (ErrorCode 91), with its own text; a host's own
    session limit stays `sessionQuota`.
12. **Agent-proxy status pacing** forgets ended or failed leases and is bounded (256).
13. **A manual Reconnect that cannot start** settles the host on `disconnected` with why.
14. **Re-probes on a new owner** run four at a time with a 20 s deadline each.
15. **The request deadline uses the gate's own clock.**

Each fix has a regression test that fails without it (gate, queue, exchange, provider gate,
list timeout, wording, web logic, owner ledger, failure classifier, leg diagnostics and the
bounded dial). VM regression with the final owner: S1 88/88 (8 panes together, 2
authentications), S2 43/44 (the create's typed `outcomeUnknown`, no owner respawn now), S3 reads
3/3, S4 2/2 panes during the respawn, R2 a muxed shell lease ended 7.5 s into a silent loss
(17.7 s with the 15 s keepalive), R3 password host 6 panes + 4 shells + Git with no extra dial.

Verification review fixes (28 November 2026):

1. **Automatic work never takes the sign-in prompt.** The mark rides on the request's own
   `AbortSignal` (`sshOwnerBackground.ts`), which reaches every owner binding unchanged, or an
   Effect region sets `SshOwnerBackground`. Marked: the remote Git status poll (2 s) and its
   invalidation refreshes, the upstream refresh fetch (15 s, the upload lease), and the remote
   folder watch (1 s). Re-delivering a stale prompt is user-only; a test shows a background
   caller after the prompt went stale leaves it for the waiting user. Bind-site audit (each
   `handle.target(` site): automatic and marked: monitors, health, connection-state re-probes,
   terminal output polls, the Git status poll, the upstream refresh, the folder watch; user
   actions: the folder picker, workspace files, shell runner and workspace Git (the status poll
   only when marked), Git fetch/push/`gh`, provider probe and leases, OpenCode v2, the ACP
   bridge, remote-agent control, backend deployment and client relay, guarded writes.
2. **A lost host's withdrawal leaves repair verbs queued.** Sign-in, trust approval, keyboard
   answers and Connect carry no queue group, so the user's submit is not taken back.
3. **A fenced host recovers per host.** A terminal start with an unknown outcome still fences
   its host, and the owner now keeps that start's child (`owner_terminal/uncertain.rs`: the PTY
   handle, or the PTY cleanup registry). The fence lifts once the child is confirmed gone. The
   first request for the fenced host terminates that child and waits for its reap once (bounded,
   about 3 s; recorded as `terminal_fence_reaped`). While fenced the client holds every other
   request, so that first request is the manual Reconnect's handshake. Connect and Disconnect
   stay admitted while fenced and reap it too. An unidentifiable start is forgotten only on the
   user's explicit Disconnect, which the owner records (`terminal_fence_forgotten`, value-free);
   never silently. The client shows the host `disconnected` (reason `outcomeUnknown`, a plain
   message naming the host, kept through `ownerFailure`) instead of connected.
4. **Stale leg diagnostics are drained** before the next leg's forward, so an older refusal
   never makes a later loss `routeUnavailable`.
5. **ErrorCode 91–94** is recorded in the s0 ledger and the finish-line plan.
6. **SSH diagnostics are line-anchored** (OpenSSH's own line openings); provider text such as
   "Connection refused" no longer makes a provider's exit 255 a lost connection, and the
   failure is classified on SSH's lines only.
7. **The state's own prompt wins** (a trust prompt that becomes a password prompt).
8. **A key target's other commands wait for its starting master** (`targetConnecting`, owner
   enforced) instead of each dialling on its own; the mark ends with the start's own bound, on
   publish, on failure or on reap.

Each has a regression test. Checks: owner crate 72, 707 (10 ignored), 9 and 2 passed; Clippy
`-D warnings`; rustfmt; a release build of the owner; verify-rust 3 and 11; protocol goldens 12;
server, web and contracts typecheck; focused server Vitest (SSH set, Git, workspace watch and
terminal host); web 154; oxfmt and oxlint on explicit file lists.
`wsSshOwnerDev.workspace.entries.test.ts` had failed since `ff2ad165b6` because it expected the
code in the plain detail. It now asserts the typed code on the error's cause and the plain
message.

**VM re-run (28 November 2026, final debug owner, OrbStack `bb-ssh-owner-linux-dev`).**

| Scenario    | Result                                                                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1          | 88/88 ok in 5.4 s; 8 panes live together; 2 authentications; states `connecting`, `connected`                                                                                                                                                                             |
| S2          | burst 44/44, slow 4/4 (each ran once), reads during the drop 3/3, panes 2/2                                                                                                                                                                                               |
| S4          | queued 8/8 ran once on the respawned owner; reads 4/4; panes during respawn 2/2; settled 1.9 s                                                                                                                                                                            |
| I1          | host B: 65 echoes and 20 Git runs, 0 failed, echo p50 51 ms, max 8.2 s (at the moment A went silent); B states `connecting`, `connected`; owner not respawned                                                                                                             |
| I2          | A: 6 `outcomeUnknown`; B: 0 failed, max 208 ms; no owner loss                                                                                                                                                                                                             |
| J1          | `routeUnavailable` in 191 ms; `disconnected` at once                                                                                                                                                                                                                      |
| F1 (item 3) | A's start forced `outcomeUnknown`; A `disconnected` (`outcomeUnknown`) with the plain message; the next request failed in 0 ms; B echo and Git ok throughout, B states `connecting`, `connected`; Reconnect ok in 74 ms; A folders, a terminal and Git ok; owner losses 0 |

F1 forces the ambiguous start with an owner hook that exists only in builds with the
`test-faults` cargo feature (off by default, so neither the dev nor the release owner contains
it; checked with `strings` on both builds). A one-shot marker file
`fault-terminal-start-outcome-unknown` in the owner's state directory reports the next
successful terminal start as `outcome_unknown` and leaves its child running. Build the harness
owner with `CARGO_TARGET_DIR=$CLAUDE_JOB_DIR/tmp/cargo-target-faults cargo build --locked -p
bigbud-ssh-owner --features test-faults`; `run.sh` points `BIGBUD_TEST_SSH_OWNER_BIN` there.

**Running the VM harness.** The scripts are in `$CLAUDE_JOB_DIR/tmp/vm-harness/` (job scratch,
not committed; no secrets kept, because keys are regenerated on every run):

1. `setup.sh`: creates VM account `bbp7vm` and `/srv/bbp7vm` with sshds `key` 42110,
   `password` 42111, `key2` 42113 and `jump` 42114 (`AllowTcpForwarding no`). On the Mac it
   creates `run/` (identity, password, known_hosts files, the `vmctl` wrapper, the VM IP) and
   `/private/tmp/bbp7st`. It refuses if a previous setup was not torn down.
2. Build the harness owner with the `test-faults` feature into its own target directory:
   `CARGO_TARGET_DIR=$CLAUDE_JOB_DIR/tmp/cargo-target-faults cargo build --locked -p bigbud-ssh-owner --features test-faults`
   (`run.sh` uses that binary unless `BIGBUD_TEST_SSH_OWNER_BIN` is set).
3. Run `run.sh <evidence.jsonl> <vm test files> [-t pattern]` to execute the scenarios.
   Example: `run.sh $CLAUDE_JOB_DIR/tmp/e.jsonl src/ssh/sshOwnerConnectionStates.vm.isolation.native.test.ts`.
4. `teardown.sh`: removes the tc rules, the sshds, every `bbp7vm` process, the account,
   `/srv/bbp7vm`, `run/` and `/private/tmp/bbp7st`, and prints what is left.

It never touches `~/.ssh`, `~/.bigbud`, the Keychain or the dev app. Evidence for this run is
in `vm-evidence-p7h.jsonl` in the job temp dir.

Observed and not changed: in the VM fixture, an owner `connect` sent outside the bound path
closed the session with `storageUnavailable`. It was not used in the end.

Still open:

- **Terminal open blocks the owner's dispatch** for the remote login (item 8 above).
- **One owner, one dispatcher.** Requests already sent to a host that goes silent still hold the
  shared pipe until that host's master keepalive ends them (about 6–9 s for a key target, 15 s
  for a credential target); a jump route's leg dials are not yet bounded like a direct master's.
  True per-host concurrency needs a concurrent owner (a protocol major change).
- **Server-side half-open sessions.** A silent loss leaves the old sshd session half-open until
  sshd's TCP keepalive ends it (stock sshd behaviour).
- **A pane reserved just before an owner loss** is still host loss at open (its reservation was on
  the lost owner); the pane must be opened again.

Evidence: value-free JSON lines (`vm-evidence.jsonl` and, for this lane, `vm-evidence-p7b.jsonl`,
`live-evidence-p7b.jsonl`, `live-evidence-p7b-baseline.jsonl`, and for the review fixes
`vm-evidence-p7c*.jsonl` and `live-evidence-p7c.jsonl`, and for the flood gap `vm-evidence-p7f-*.jsonl` (`-final` is the canonical run), and for review
round 3 `vm-evidence-p7g-round3.jsonl`, in the job temp dir). The host
loopback live tests (5/5, the new authentication count included) pass with these changes.
