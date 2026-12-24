# Terminal engine, predictive typing and in-place host upgrades

**Date:** 23 December, 2026
**Status:** All three phases built, uncommitted. Idle-machine benchmark (A7) qualified. Waiting for user testing (Gate B) and a signed macOS check (Gate C)
**Owner:** implementer agent, for the bigbud terminal

## Summary

Three improvements, built mostly in `crates/bigbud-terminal`, in this order:

1. **Screen engine.** Replace `vt100` with a grid owned by the crate and driven directly by the existing scanner. Background terminals process output faster, use less memory, and keep emoji aligned with what the user sees.
2. **Predictive typing.** On slow remote connections, show typed characters at once and correct them when the host answers.
3. **In-place host upgrades (macOS and Linux).** Replace the running terminal host's program without ending the user's shells.

Each phase ships on its own. Phase 1 changes no protocol, setting or default.

## Related Work

- Bigbud note: None identified. The work comes from a chat comparison with Orca, Tern, herdr and t3code.
- Kanban card: None identified, for the same reason.
- [Terminal lifecycle plan](2026-11-21-terminal-lifecycle-plan.md): §13 budgets, R1 screen model, Q1 qualification, M10 Windows.
- [Terminal library extraction](2026-12-23-terminal-library.md): how the crate was formed.
- [Terminal continuity and command evidence](2026-12-22-terminal-continuity-and-command-evidence-plan.md).
- [Optional terminal runtime](2026-12-22-optional-terminal-runtime-plan.md).

## Problem

### Speed, memory and emoji (Phase 1)

- The original target was 50 MiB/s of output per terminal. Plain `vt100` reaches 35–39 MiB/s on the development machine, so no change to bigbud's own code could meet it (lifecycle plan §13). The missing idle-machine result is one of the things holding back default-on.
- Every byte is parsed twice: once by `scanner.rs`, once by `vt100`. Much of the model then repairs `vt100`'s result by sending it more escape sequences.
- A full terminal (200×50 with 1,000 rows of history) needs about 6.8 MB, over the original 6 MiB budget, which was raised to 7 MiB to fit.
- The app joins emoji such as 👩‍💻 into one character cell and uses Unicode 11 widths (`packages/shared/src/terminalUnicodeProvider.ts`). `vt100` does neither, so a restored background terminal can be misaligned. The random-stream check never generated these characters.

### Typing on slow links (Phase 2)

A typed character appears only after a full round trip. The web queue also keeps one write in flight (`apps/web/src/components/terminal/TerminalInputQueue.ts`), and Direct SSH output is polled every 25 ms, backing off to 400 ms when idle (`apps/server/src/ssh/sshOwnerClient.terminalAdapter.replay.ts:8-13`).

### Upgrades (Phase 3)

After an update, an old host keeps running its old program until its last terminal closes. Terminals survive, but fixes do not reach them.

## Goals

- **G1.** `vt100` is no longer in the shipped agent or SSH owner, and no new dependency replaces it.
- **G2.** Snapshots restore in xterm.js at least as faithfully as today, on the corpus and on random streams, now including joined emoji, new emoji and combining marks.
- **G3.** Ingest is at least twice as fast as the frozen `vt100` model under the same conditions, and a full 200×50+1,000-row model stays within 6 MiB.
- **G4.** Snapshot serialization stays within 15 ms p95.
- **G5.** On links slower than 30 ms, ordinary typing appears within one frame and never leaves wrong characters behind.
- **G6.** Predicted text is never shown at a password prompt.
- **G7.** A macOS or Linux host can move to a new program version with every shell, screen and unread byte preserved.

## Non-Goals

- Changing `terminalHostEnabled` or any other default.
- Reflowing old rows on a width change, or storing strikethrough, blink, hidden, overline, underline style or colour, insert mode or autowrap-off natively. These stay reported through `fidelity`. The new grid makes them possible later.
- Prediction for full-screen programs, and WebAssembly in the web app.
- In-place upgrades on Windows, which keeps today's draining generations.
- Replacing xterm.js in the web app.

## Current State

- `crates/bigbud-terminal/src/terminal_screen/`: `scanner.rs` tokenizes output, `tracker.rs` holds state `vt100` lacks, `model.*.rs` feeds and repairs `vt100`, `probe.rs` reads its hidden state by mutating a copy, and `serialize.*.rs` writes snapshots.
- `tests/goldens/` has 30 fixtures checked against real xterm.js by `apps/server/src/terminal/Layers/TerminalScreenFidelity.goldens.test.ts`. `export_random_stream_goldens` feeds random streams to the same check. The last recorded result was 1,000 of 1,000 identical.
- Input: `crates/bigbud-terminal/src/pty/input.rs` writes each client sequence once and never replays an uncertain one.
- Host start: `crates/bigbud-remote-agent/src/supervisor/bootstrap.rs` binds the socket and serves connections. `crates/bigbud-terminal/src/pty/child.rs` has exclusive authority to reap each shell.

### Engine decision (evidence, 23 December 2026)

The first proposal was `alacritty_terminal`'s `Term`. Running 0.26.0 against xterm.js's rules ruled it out:

| Input                                 | xterm.js          | `alacritty_terminal` 0.26.0    |
| ------------------------------------- | ----------------- | ------------------------------ |
| Erase screen (`ED 2`)                 | History unchanged | Pushes the screen into history |
| Erase above (`ED 1`), cursor on row 2 | Clears row 1      | Leaves row 1                   |
| Delete 5 characters at column 4 of 6  | Keeps `abc`       | Keeps only `a`                 |

It also allocates 1,000 rows on the first scroll, keeps the inactive screen private, would remain a second parser, and brings about 28 transitive crates. The xterm.js rules must live in our crate whichever grid is used, so the storage underneath is the small part.

**Decision:** own the grid. It is applied straight from scanner tokens, which removes the second parse, the repair sequences and the probe. `vt100` and `alacritty_terminal` are no longer needed for the product. `alacritty_terminal` stays a test-only comparator.

**Cost accepted:** bigbud maintains the grid. The corpus, random streams and xterm.js check are what make that safe.

### Keep or revert (set on 23 December 2026, before any result)

The new grid stays only if it passes every row, measured against the frozen `vt100` model on the same input and machine. If one row fails and cannot be fixed, Phase 1 is reverted and `vt100` stays.

| Measure                                                   | Must reach                                                  |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| Restored screen equals real xterm.js, 30 fixtures         | No unexplained difference                                   |
| Same check, at least 1,000 random streams                 | No unexplained difference                                   |
| Same check, streams with joined emoji and combining marks | No unexplained difference, and fewer than the `vt100` model |
| Output processed per CPU second, mixed output             | At least 2 times the `vt100` model                          |
| Same, box drawing and CJK, and coloured background        | Not slower than the `vt100` model                           |
| Memory of a full 200×50 terminal with 1,000 history rows  | At most 6 MiB, and less than the `vt100` model              |
| Snapshot serialization, p95                               | At most 15 ms, and not more than 10% slower than `vt100`    |

**Result: keep.** Every row passed on 23 December 2026, on an Apple Silicon Mac in a release build. The machine was busy, so both engines ran alternately and were timed in CPU time (median of 5 runs).

| Measure                                               | `vt100` model            | New grid        |
| ----------------------------------------------------- | ------------------------ | --------------- |
| 30 fixtures in real xterm.js                          | Pass                     | Pass            |
| Random streams, all character types, correct          | 685 of 1,500 (7 crashed) | 1,500 of 1,500  |
| Random streams, ordinary emoji and accents only       | 802 of 1,500 (6 crashed) | 1,500 of 1,500  |
| Random streams on the final code, correct             | Not run                  | 6,000 of 6,000  |
| Mixed output per CPU second                           | 31 MiB                   | 240 MiB (7.7×)  |
| Box drawing and CJK per CPU second                    | 77 MiB                   | 140 MiB (1.8×)  |
| Coloured background per CPU second                    | 56 MiB                   | 298 MiB (5.3×)  |
| Memory, 200×50 with 1,000 history rows, mixed / dense | 6.8 MB / 6.8 MB          | 1.5 MB / 3.5 MB |
| Snapshot serialization p95, mixed / dense             | 2.7 ms / 5.4 ms          | 0.9 ms / 3.5 ms |

The crashes were an `unwrap` inside `vt100` 0.18.1 (`screen.rs:985`), reached when a later character changes the width of the one before it.

## Phases

### Phase 1: screen engine

**Goal:** G1–G4. **Depends on:** nothing. **Safe alone:** yes; public types, wire format and checkpoint format are unchanged.

1. Freeze the current model outside the repository as a comparison copy; record baseline tests and speed.
2. Add `terminal_screen/grid/`:
   - `cell.rs`: 16-byte cells, colours and attributes.
   - `row.rs`: rows that store only written cells, with joined characters kept per row.
   - `buffer.rs`: one screen's rows, history, cursor, saved cursor, margins and resize, following xterm.js `Buffer`.
   - `screen.rs` and split files: printing, editing, modes and screen switching, following xterm.js `InputHandler`.
   - `width.rs`: the app's Unicode 11 widths and emoji joining.
3. Drive the grid from `model.feed.rs`. Remove `model.bce.rs`, the repair paths and `probe.rs`.
4. Simplify `tracker.*` to what is still tracked outside the grid.
5. Port the serializer, checkpoint and tests. Extend random streams with emoji, combining marks, `REP`, `HPR`, `VPR`, `DECALN` and `DECSTR`.
6. Remove `vt100` from `Cargo.toml` and `Cargo.lock`. Rename the benchmark's "raw vt100" line and its parser together.
7. Measure speed, memory and serialization against the frozen copy. Record the idle-machine result in the lifecycle plan when the machine is idle.

**Rows and memory:** history is bounded as today (default 1,000, maximum 10,000 rows). Joined characters are capped per cell and counted in `estimated_bytes`, so hostile output cannot hide memory.

**Rollback:** revert the phase. Checkpoints hold terminal output rather than engine state, so both versions read each other's.

**Exit criteria:** G1–G4 hold; corpus and random xterm.js checks pass; Clippy, format and tests pass for the crate and both consumers.

### Phase 2: predictive typing

**Goal:** G5–G6. **Depends on:** nothing.

**Design corrected on 23 December 2026.** The first design had the host report when input was hidden, through new protocol fields. Reading the code ruled that out:

- A Direct SSH terminal is a local `ssh` client. Its local terminal is in raw mode, so the host cannot see the remote shell's echo setting and would report "safe" at a password prompt.
- The app has no input or output sequence numbers, and an older server rejects a terminal helper that advertises an unknown capability.

The predictor therefore lives in the web app only and trusts nothing but visible echo. It works for every connection type and for old hosts, with no protocol change.

1. **Predictor.** A pure state machine. Each typed character is tracked with the cell it should appear in, and confirmed only when that cell shows it and the cursor has moved past it.
2. **Trust.** Nothing is drawn until the shell has echoed a character on the current line. Trust ends at Enter, any other control key, paste, resize, screen switch, reconnect, failed write, timeout, a mismatch, or output that moves the cursor unexpectedly. A line that looks like a password prompt is never trusted.
3. **What is predicted.** One-column printable characters, Backspace over characters typed on this line, and Left and Right within them. Never in full-screen programs, in the middle of existing text, or at the last column.
4. **When it shows.** The delay is measured from keystroke to visible echo. Prediction starts above 30 ms and stops below 20 ms. This replaces the separate Gate A measurement, because a fast connection never shows a prediction.
5. **Overlay.** Guesses are drawn in a separate layer. They are never written into xterm.js or its history.
6. **Setting.** On by default for slow connections, with an off switch.

**Failure behaviour:** the host stays the only source of truth. A wrong or late echo removes every guess. Input is never resent or changed.

**Files:** `apps/web/src/components/terminal/TerminalPrediction.*`, terminal settings in `packages/contracts` and `apps/web`.

**Tests:** state machine unit tests, including hidden prompts and typing ahead of one; browser tests with added delay against real xterm.js.

**Exit criteria:** G5–G6 hold, including a test proving nothing is drawn at a hidden prompt.

### Phase 3: in-place host upgrades (macOS and Linux)

**Goal:** G7. **Depends on:** Phase 1, because the saved screens come from its grid.

**Scope:** the local desktop terminal host. Managed remote hosts, the Direct SSH helper and Windows keep today's draining generations.

The host replaces its own program with `exec`. The process ID stays the same, so shells remain its children and exit codes still arrive.

**Starting an upgrade.** At startup the app compares the build of each running host with its own. If they differ, and the host reports `supervisor.in-place-upgrade`, the app runs `<new binary> --upgrade-supervisor`. No terminal connects to a host until this check has finished.

**In the old program:**

1. **Check.** The epoch must match. The new binary must be a regular file, owned by the user and not writable by others. It must start (`--check-upgrade`).
2. **Refuse when unsafe.** A running transfer or job, unsettled input, a terminal that is opening or closing, active agent hooks, or a screen that is not ready each refuse with a named reason.
3. **Freeze and save.** Pause every terminal and write one owner-only, checksummed file (`protocol/terminal-handoff/v1.proto`): screens, unread output and sequence numbers, input record and receipts, policy, notices, epoch and descriptor numbers.
4. **Confirm.** The new program reads that exact file and must accept it.
5. **Switch.** Keep only the terminals, the socket and the lock open, then `exec`.

**In the new program:** read, verify and delete the file, take over the descriptors, rebuild every terminal and serve the same socket with the same epoch.

**Identity in the app.** Saved terminal ownership names the build a host was launched with. An upgraded host therefore keeps that launch identity for its lifetime, stored as `launchedAs` in `hosts.json`, while the record also names the build it runs now. The app accepts a changed build only with the same epoch and the upgrade capability.

**Rollout.** Off unless `BIGBUD_TERMINAL_HOST_UPGRADE=1`, because macOS may tie privacy permissions to the original program (Gate C).

**Failure behaviour:**

| When it fails                  | Result                                                     |
| ------------------------------ | ---------------------------------------------------------- |
| Before `exec`, or `exec` fails | The old host continues and the handoff file is removed     |
| New program rejects the file   | Caught by the confirmation step, so the old host continues |
| Crash after `exec`             | Terminals end. This window is small, and is the main risk  |

**Known limits:**

- An app version without this feature cannot reattach terminals on a host that was already upgraded.
- If `hosts.json` is lost after an upgrade, the app no longer recognises that host's terminals.
- A host started by a version without this feature cannot be upgraded. It drains as today.

**Files:** `crates/bigbud-terminal/src/pty/`, `crates/bigbud-remote-agent/src/supervisor/upgrade*.rs`, `crates/bigbud-remote-agent/src/session/upgrade*.rs`, `apps/server/src/terminal-host/localTerminalHost.upgrade.ts`.

**Tests:** handoff round trips and damaged files; real-binary upgrades with running shells, continuous output, ordered input, shells ending around the switch, every refusal, and 24 busy terminals; an app-level test that starts the app with another build, both ways.

**Exit criteria:** G7 holds over 100 consecutive upgrades under load with no lost or repeated byte.

## Risks And Decision Gates

| Risk                               | Handling                                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The new grid differs from xterm.js | Port from xterm.js source; compare corpus and random streams with real xterm.js; compare with the frozen model |
| xterm.js changes its rules later   | The golden check runs against the installed version, and a test compares the width table                       |
| Speed measured on a busy machine   | Compare old and new side by side using CPU time; set the budget only from an idle machine                      |
| Prediction reveals a password      | Nothing is drawn before an echo is seen on that line, prompt text is checked, and tests must fail closed       |
| An upgrade loses terminals         | Precheck, refuse when unsafe, hidden switch                                                                    |

- **Gate A:** replaced by the live delay measurement in the predictor. The user asked to continue on 23 December 2026.
- **Gate B (before Phase 2 ships):** the user tests it and confirms the default for the setting.
- **Gate C (before Phase 3 ships):** signed macOS test results and explicit approval to enable it.
- **Gate D (any default-on change):** remains with the lifecycle plan. **23 December 2026:** the user chose to keep the local terminal host opt-in, clearly labelled as a preview in Settings, until Q1.

## Testing And Validation

Scoped checks only; broader runs need approval.

```sh
cargo fmt -p bigbud-terminal --check
cargo clippy --locked -p bigbud-terminal -p bigbud-remote-agent -p bigbud-ssh-owner --all-targets -- -D warnings
cargo test --locked -p bigbud-terminal
bun run --cwd apps/server vitest run src/terminal/Layers/TerminalScreenFidelity.goldens.test.ts
bun run --cwd apps/server vitest run src/terminal-host/terminalHostBench.results.test.ts
```

Random streams: export with `BIGBUD_SCREEN_EXPORT_RANDOM=<dir>`, then run the golden test with `BIGBUD_SCREEN_GOLDENS_RANDOM_DIR=<dir>`.

## Acceptance Criteria

- [x] **A1.** `cargo tree` shows no `vt100` in the agent or SSH owner, and no new external crate.
- [x] **A2.** All corpus goldens pass in xterm.js; every changed golden is reviewed.
- [x] **A3.** At least 1,000 random streams restore with no unexplained difference, including the new characters and sequences.
- [x] **A4.** The width table matches the app's Unicode 11 widths for every code point.
- [x] **A5.** At least twice the frozen model's ingest speed; full model within 6 MiB; serialization within 15 ms p95.
- [x] **A6.** Format, Clippy, tests and the 400-line limit pass for the crate and its consumers.
- [x] **A7.** The idle-machine benchmark is recorded in the lifecycle plan.
- [x] **A8.** Phase 2 exit criteria. Real slow links and the default remain for Gate B.
- [x] **A9.** Phase 3 exit criteria. The signed macOS check remains for Gate C.

## Open Questions

- What round-trip delay do real users see on remote terminals? (Gate A)
- ~~Should predictive typing be on automatically for slow links, or opt-in at first? (Gate B)~~ **Decided 23 December 2026 (user):** on by default (`terminalPredictiveTyping` defaults to `true`). Gate B still needs the user's hands-on test.
- Do macOS privacy permissions survive the in-place switch in a signed build? (Gate C)

## Progress

- **23 December 2026:** plan written; `alacritty_terminal`'s `Term` tested and rejected; Phase 1 started. Baseline: 43 screen tests passed, 3 benchmarks ignored.
- **23 December 2026 (Phase 1 built):** the grid replaced `vt100`; no crate was added. The strict xterm.js check also compares marks that joined nothing. Random streams now include joined emoji, lone marks, `REP`, `HPR`, `VPR`, `DECALN`, `DECSTR`, and controls inside sequences; a second test resizes at random. 60,000 seeds of each round-trip test passed.
- **Known limits:** a mark arriving right after a snapshot does not join the character printed just before it (`vt100` had this too). Character set history after a soft reset may not be re-creatable, and is reported as `charset_state`.
- **23 December 2026 (Phase 2 built):** predictive typing lives in the web app only. Trust is stricter than planned: a space, a mask character, a line without a prompt, or a key typed less than one round trip after Enter never establishes it. Remaining risk: text typed ahead while `sudo` or `ssh` starts is echoed by the terminal itself, so one later key may show for up to one round trip before the password prompt arrives.
- **23 December 2026 (Phase 3 built):** 100 consecutive upgrades with 24 busy terminals lost and repeated nothing, on macOS and on Linux (a container). The app-level test exposed a race, now fixed with a regression test: a reopening terminal connected while the upgrade ran and kept the connection that the switch had cut. Connections now wait for the startup check.
- **Checks (23 December 2026):** format, Clippy (macOS, Linux and Windows targets) and all tests of the four crates pass, as do the app's terminal host tests with real binaries. `TerminalViewport.session.browser.tsx` fails, and fails the same way on unmodified HEAD.
- **23 December 2026 (benchmark on a busy machine):** `benchmark:terminal-host -- --runs 3` on an M1 Max with a load average of 44–48 on 10 cores. Every measurement passed, but the run is not qualified because the machine was not idle. Mixed output 237–243 MiB/s, box drawing 126–133 MiB/s, coloured background 292–306 MiB/s, 0.04% of a core at 100 KB/s, serialization p95 0.8–0.9 ms mixed and 3.2–3.3 ms dense, host RSS peak 164 MiB at 24 PTYs. The first attempt hung: the RSS test waited for more than 6 MiB of screen memory per terminal, which only the old engine reached, so it now waits for screen memory to stop growing, with a 2-minute limit.
- **23 December 2026 (A7, idle machine, qualified):** the user ran `benchmark:terminal-host -- --runs 3` from a plain terminal with bigbud quit, on an M1 Max with a one-minute load of 2.2 on 10 cores. The script marked the run idle and `qualified: true`. Mixed output 246.7–254.9 MiB/s (median 254.4), box drawing 128.8–134.5 MiB/s, coloured background 313.8–317.2 MiB/s, 0.04% of a core at 100 KB/s, serialization p95 0.71–0.74 ms mixed and 2.85 ms dense, screen models 79 MiB and host RSS peak 166–168 MiB at 24 PTYs. Result file: `/tmp/bigbud-terminal-bench-a7-2.json`.
