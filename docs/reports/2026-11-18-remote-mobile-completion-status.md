# Remote and mobile completion status — 18 November 2026

## Summary

Every phase of the [remote agent plan](../plans/2026-11-13-remote-agent-manual-install-plan.md)
(P1–P8, tracked in the [remote completion plan](../plans/2026-11-17-remote-completion-plan.md))
and the [production native mobile composition](../plans/2026-11-17-production-native-mobile-composition-plan.md)
is implemented and committed on `dev`. Every live-testable part has been run on disposable Lima
Ubuntu 22.04 arm64 VMs with fixture-signed builds from `git archive` snapshots. Each live run
found defects. Some fixes have been re-run live; the later ones are so far verified only by unit
and focused tests (see [Fixes and how they were verified](#fixes-and-how-they-were-verified)). A
live arm64 re-run of the test-only fixes is in progress, and its report will follow. What remains
after that needs real infrastructure, credentials, hardware or a decision that only the user can
provide.

**Decision (27 November 2026):** the remote backend is dropped on Windows clients. A Windows
desktop app does not set up, open or relay a remote backend on a Linux server; the server and
desktop shell refuse with "The remote backend isn't available on Windows yet." Windows remote
hosts remain a non-goal. Windows client items are deferred, not failed; x86_64 items stay open.

`dev` and `main` are pushed with identical trees (as of `c1fb549ede`, 19 November 2026). `main` was
updated from `dev` (dev wins) without a tag; no release has been cut. CI on `main` is green, including
the four desktop release builds and release asset assembly (runs 44411611021, 44424907501,
44436280799).

## Proven live (arm64 Lima, fixture keys)

| Area                                                                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| P6 persistent terminals: S1–S5, real prior-boot recovery, restart status, P6-7, P6-4b, P6-4c, Linux-client rows, Electron Quit/relaunch                                                                                                                                                                                                                                                   | [P6 acceptance](2026-11-17-remote-p6-head-acceptance.md)                                                            |
| M1 managed backend under systemd: setup, start/stop, exit 0 on stop, crash restart, crash-loop needs-repair, terminal survival, SIGTERM reaping, no-linger accounts, boot autostart 3/3                                                                                                                                                                                                   | [M1 acceptance](2026-11-17-m1-live-systemd-acceptance.md)                                                           |
| M2 deployment and multi-client: laptop deploy from macOS with an agent-held key, adoption, idempotent retry, hash-mismatch, laptop upload, one receipt per command, one approval answer, snapshot plus tail, relay pinning. Not run: 30-minute recovery and two physical laptops (two relay leases from one laptop stood in)                                                              | [M2/M3 acceptance](2026-11-18-m2-m3-live-acceptance.md)                                                             |
| M3 safe runtime updates: automatic deferral then activation, pending approval blocks, interrupting update with consent, stale consent, Rust terminal PID unchanged, disk-full and downgrade refused, failed-trial rollback, interrupted restore, manual recovery, workspace-mode reservation                                                                                              | [M2/M3 acceptance](2026-11-18-m2-m3-live-acceptance.md)                                                             |
| M5 measurements (1/4/8 sessions) and linux/arm64 deletion                                                                                                                                                                                                                                                                                                                                 | [Measurements](2026-11-18-remote-backend-measurements.md), [arm64 deletion](2026-11-18-linux-arm64-deletion-fix.md) |
| M6 / P8 peer orchestration: pairing with confirmed pin, delegation, partition recovery with one child per dispatch, coordinator restart, cancel during partition, revoke, host-key pinning, forced-command isolation, laptop-free completion, restarted workers. Not covered: the Settings > Peer hosts UI live, approval waits on the worker, grant expiry, two physical laptops, x86_64 | [P8 acceptance](2026-11-18-p8-live-acceptance.md)                                                                   |
| Mobile native composition: inputs, consent, activation, original-child readiness, revoke with confirmed exit and same-CAS cleanup, successor adoption, Gone path, orphan repair, evidence-based resolve                                                                                                                                                                                   | [Increment 7](2026-11-18-mobile-increment-7-live-acceptance.md)                                                     |

## Verified in code only (focused tests, mutation-checked)

- M4 provider provisioning and lazy optional SDKs; the conformance harness self-test (counts as no
  acceptance).
- Renderer per-backend windows, backend-scoped storage, the update UI and the peer pairing UI
  (unit and browser tests; no packaged-app run).
- Release notices, the Rust licence inventory, and the CI workflow for backend graphs (not yet
  run on GitHub Actions).
- Reproducible builds: tsdown on rolldown 1.1.5 gives byte-identical server bundles and graph
  archives; loader-region re-pins were security re-reviewed.

## Fixes and how they were verified

Fixed and re-run live (arm64 Lima):

- M1 lifecycle defects F1–F7 (`376819c1fd`), re-run with 3 of 3 boot autostarts
  ([M1 acceptance](2026-11-17-m1-live-systemd-acceptance.md)).
- M2/M3 runtime update and deployment defects (`31ad97c358`)
  ([M2/M3 acceptance](2026-11-18-m2-m3-live-acceptance.md)).
- P8 defects F-P8-1–F-P8-4 and idle-project hydration (`d220098854`)
  ([P8 acceptance](2026-11-18-p8-live-acceptance.md)).
- Mobile gateway defects F1–F8 (`55bb012f73`)
  ([Increment 7](2026-11-18-mobile-increment-7-live-acceptance.md)).
- Thread and project deletion on linux/arm64 (`295df61927`); single deletes and the project
  delete pass live ([arm64 deletion](2026-11-18-linux-arm64-deletion-fix.md)).
- Launcher rollback of a runtime update that never starts (`8ce8df26e7`)
  ([report](2026-11-18-launcher-rollback-unbootable-runtime.md)).

Fixed, verified by unit and focused tests only (not yet re-run live):

- Canonical compaction stall and project cascade resource leak (`d8beeded52`), which also covers
  the arm64 deletion report's DEFERRED cascade, project and retention rows and its PARTIAL manual
  retention row.
- O-2 (20 s backend stops with open WebSockets) and O-6 (repeated Chats bootstrap)
  (`51ce573251`, [report](2026-11-18-o2-o6-shutdown-and-chats-bootstrap.md)).
- Unbounded structures F-B1–F-B3 and F-B5–F-B9 ([report](2026-11-18-unbounded-structures-fixes.md)),
  F-B10 did not reproduce. F-B4 eviction (`e84335fe60`) was reverted after the live re-run
  (see follow-ups, [report](2026-11-18-read-model-eviction.md)).
- Mobile stage retirement: consent cycles are unlimited and old stages retire safely
  (`cc85ccbbfc`, [report](2026-11-18-mobile-stage-retirement.md)).
- O-1 persisted installation identity fallback for hosts without `/etc/machine-id`
  (`79a55b6136`, [report](2026-11-18-o1-installation-identity-fallback.md)).
- Late peer refusals delivered once to the coordinator thread, and `backend setup` naming the
  non-private path with the `chmod` fix (`f49e521f6e`,
  [report](2026-11-18-peer-rejection-and-setup-permissions.md)).

A live arm64 re-run of these is in progress; its report will follow.

## Needs the user

1. **Push and CI: done.** `dev` and `main` are pushed and CI is green. Getting there fixed 24 CI job
   failures hidden behind the first Rust failure (6 product bugs: Rust journal/log flock release
   on fork, OpenCode v2 receipt admission race, `.ts` import extensions, a DOM-less settings
   guard, a stale handshake constant), four runner-dependent tests, and three load-flaky tests
   root-caused as test races (supervisor replay window, lease recovery fork window, scripts
   timeouts now 30 s). The release workflows (backend graph, musl agents) only run on a tag and
   are still untested on GitHub.
2. **Redeploy bigbud.app** so `https://bigbud.app/remote-agent.sh` serves the script (it returned
   the homepage on 17 Nov). Cloudflare Pages deploys bigbud.app from the `marketing` branch, not
   `main`. `main` is updated; remaining order: squash-merge `main` into `marketing`, push, then
   run `bun run verify:published-remote-agent-script`
   ([handoff](../validation/remote-backend-release-handoff.md)).
3. **Signing: resolved.** One Ed25519 key, id `release-2026`, signs the remote agent and backend
   graph manifests. It was set as repository secrets on `youpele52/bigbud` on 18 November 2026,
   and the only copy outside GitHub is in the user's password manager. The app pins it
   (`2b78407ac3`): release manifests and graphs signed by any other key are refused.
4. **Licences: resolved** (`dc66b324a7`): real upstream licence texts are vendored and
   hash-checked, Copilot stays with its licence, and notices ship beside the agent, gateway and
   asset artifacts. The user read Anthropic's terms and confirmed they cover shipping the Claude
   agent SDK ([handoff](../validation/remote-backend-release-handoff.md)).
5. **Provider conformance:** run the harness with real credentials per tuple
   ([commands](2026-11-18-provider-conformance-harness.md)).
6. **Phone and Tailscale:** authenticated mobile route admission needs real Tailscale Serve and a
   physical phone ([phone retest](../validation/2026-11-13-mobile-phone-retest.md)); also the
   original cellular failure.
7. **Real VPS and x86_64:** all live runs were arm64 VMs. The user has one real x86_64 VPS;
   repeat the M1–M6 checklists, mobile increment 7 and the M5 measurement matrix there. A real
   arm64 VPS run is deferred by the user (18 November 2026); arm64 stays covered by the Lima VM
   runs.
8. **D4 resolved:** default kept. The first release with backend graphs ships gnu and musl remote
   agents; the release after it drops gnu
   ([prep](2026-11-17-d4-musl-only-cutover-prep.md)).
9. **O-1 resolved:** the user chose a persisted random installation id as the fallback identity
   on machines without `/etc/machine-id`; implemented in `79a55b6136`
   ([report](2026-11-18-o1-installation-identity-fallback.md)). Reattach after a container
   restart is still refused by design.
10. **Packaged desktop app runs:** the P4 launcher gate on macOS and Linux; the
    `?backend=` window; the update UI; the Settings > Peer hosts UI; the packaged
    `bigbud://app` origin; and x86_64 P6 clients. The P4 launcher gate on Windows and Windows P6
    clients: Deferred: Windows clients dropped for the remote backend (decision 2026-11-27).
11. **Two physical laptops:** M2 30-minute recovery and two-laptop approval, and the P8
    two-client exit.

## Follow-ups (code and docs)

- Client trust-key pinning: done (`2b78407ac3`).
- `--restart never` delays launcher rollback until the next manual start: documented in
  `docs/COMMANDS.md` (`be47c063e7`).
- D4: apply the prepared gnu-drop workflow diff for the second release with backend graphs.
- **D-1: fixed** (`130c301ba0`). The wedge under concurrent sessions was a lock-order deadlock
  between the provider session directory's write lock and the single SQLite connection, present
  since `07356fbac1` (25 October) and not caused by eviction: dev without eviction wedged in 2 of
  4 live runs. The directory lock is now always taken before the SQL transaction
  ([report](2026-11-19-d1-eviction-wedge-and-d2-d3-live.md)).
- **F-B4 read-model eviction re-landed** (`e1255fd5d1`), with the sweeper running once per
  interval. Live: 4 of 4 runs at 1/4/8 sessions complete and the read model stays at 500
  resident threads.
- **D-4: fixed** (`41b5a05063`). After the D-2 fix, a project delete could time out at 30 s with
  its threads already deleted: the read-model settle waiter subscribed after its first check
  and missed the commit in between. It now subscribes first and re-checks every 500 ms.
- **Reactor-cursor pruning risk: fixed** (`5b2351dbbc`). The risk was real, and it was
  reproduced: a reactor held on one event while its thread was deleted hit a replay gap and
  stopped for the rest of the process. Every thread and project pruning path now checks the
  oldest open domain-event cursor in its delete transaction (`EntityPurge.proof.ts`) and waits up
  to 2 s for cursors to catch up first. A reader still behind after that defers the pruning to
  its retry. Re-checked on 28 November.
- **D-2: fixed** (`cfea37bc6c`). Baseline verification built its workspace repositories with the
  live runtime's memo map, so it hashed the live database instead of the replay: a live change
  during verification (a cascade) rejected a matching candidate and held cleanup for the
  15-minute cooldown, and with no live change verification compared nothing (a safety hole since
  at least `58113ce35e`). The workspace now uses a private memo map. Live re-run PASS on 19 November.
- **D-3: fixed** (`d5232c7879`). Per-thread retention deletes recorded a single delete but took a
  subtree fence, so the handler mistook its own fence for a cascade and returned; only a restart
  cleared it. Live re-run PASS on 19 November.
- A legacy-subtree retention run can still upgrade a direct delete's fence (an existing test
  asserts it).
- **`skipped_active` deletion aborts: fixed** (`5b2351dbbc`). They log a structured warning that
  has only IDs and fixed reason values, and they add a `thread.delete.skipped` activity.
- **`peer_dispatch_status` worker `waiting` state: fixed** (`b37eb230f9`). It shows the child
  as `running` or `waiting`, with the wait reason and guidance.

The unreachable legacy OpenCode synthetic-workspace path is removed (`9c142552ee`).

## Evidence

Every live run is archived under `~/DevWorld/bigbud-evidence/` with a `.sha256`, without private
keys or tokens. Reports for each milestone are in this directory, dated 17–18 November 2026.
