# Repair baseline verification and remove background load

**Date:** 22 December, 2026
**Status:** Proposed. Ready for implementation
**Owner:** Unassigned
**Created:** 2026-12-22 14:05 CET
**Last modified:** 2026-12-22 14:17 CET (after independent review round 2 of 2)
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected:** branch `dev` at `8ac717c69b8c412ff117f0e5b9d5de7e9fa81db0`; installed app 0.4.3 (latest applied migration: 194)

All paths below are relative to the project root. `S/` stands for `apps/server/src/`.

## Summary

The server spends about half its time re-verifying a projection baseline that can never pass: it replays old events through newer code and compares the result with rows that older code wrote. That failure also stops deleted threads being cleaned up and the event log being trimmed.

This plan starts a fresh baseline whenever the projection rules change, makes any future mismatch name its cause and back off, and removes four smaller sources of avoidable load: a reconcile loop, repeated retention waits, a blocking Codex check, and a font request that blocks first paint.

## Related Work

- Bigbud note: none identified. The work came from a performance review in chat.
- Kanban card: none identified, for the same reason.
- `docs/plans/2026-11-06-bounded-database-growth-and-loading-plan.md`: event-log maintenance, which needs a verified baseline to advance.
- `docs/plans/2026-09-23-thread-retention-and-deletion-plan.md`: why retention waits for proven cleanup. This plan keeps that rule.
- Commit `cfea37bc6c0`: made verification hash the replay instead of the live database. It warned that "real replay/restore drift that was hidden before will now reject candidates". This is that drift.
- Commit `42e0897ff8c`: added migration 199.

## Problem

### Confirmed: verification fails on every run

Measured read-only on the packaged database (`~/.bigbud/userdata/state.sqlite`, 8.9 GB) and its traces.

- The only verified baseline is id 620, sequence 5,786,597, from 16 November. Candidate ids have since reached 2181.
- In about 23 hours of traces there were 40 verification runs of 15–33 minutes each: 38 returned normally, 2 failed with "database or disk is full". No new baseline was verified. A run that returns normally without verifying means the hashes did not match.
- Each run replays every event since baseline 620 (857,094 events at inspection).

**Root cause (high confidence).** Verification assumes that replaying events through today's code reproduces today's live rows. That stops being true when an update changes the rules, and nothing resets the baseline when that happens. Live rows keep what the older code or a migration wrote; the replay starts from the old baseline and applies the new rules.

Four separate differences are confirmed on threads that still exist, by comparing the interrupted verification workspaces with their candidate rows:

| Difference                                                           | Cause                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `projection_turns.checkpoint_completed_at` empty in the replay       | Migration 168 (or 169, where 168 had already run) added and filled the column on 21 November, but not in stored baselines |
| 95 turns `running` in the replay, `completed` live                   | Commit `2c11138f9b0` changed when a turn counts as finished                                                               |
| 96 activities with a `sequence` in the replay, null live             | Commit `5f89e5d62d9` changed what the projector stores                                                                    |
| `projection_threads.latest_terminal_activity_at` empty in the replay | `S/terminal/activity/terminalActivity.sql.ts` writes it directly, with no event. 33 of 103 threads have a value           |

The first three are one-off effects of an update. The fourth recurs whenever a terminal is used. There may be more: the workspaces were partial, and no full comparison has been run.

**The next update would add another.** Migration 199 is on `dev` but not in 0.4.3. It removes pending turn rows (16 in the live database) that baseline 620 still holds, and its projector rule reads two runtime tables that a replay does not have. Projector files have changed in six commits since 16 November, so repairing differences one by one would not last.

**Baseline 620 was not replay-checked either.** Until commit `cfea37bc6c0` (19 November), verification hashed the live database by mistake. Baseline 620, from 16 November, was accepted that way.

### Confirmed: consequences of the failure

- **Cleanup never settles.** Canonical pruning needs a verified baseline. 151 deletion proofs are unpruned and 156 deletion intents are open.
- **Retention waits constantly.** All 656 traced `ThreadRetention.executeItem` calls ended at about 120 seconds, back to back for 21.8 hours.
- **The event log cannot shrink.** `event_log_maintenance_state` reports `floor_held_by = baseline`.
- **Leftover files.** `projection-baseline-verification/` holds about 7 GB from interrupted runs, back to August. The volume has 28 GB free.

### Confirmed: independent sources of load

- **Reconcile loop.** `S/orchestration/Layers/ProviderRuntimeIngestion.periodic.ts:87` treats any non-null `pendingTurnControlOperation` as active. Finished operations stay on the thread (17 of 103 threads), so those with no live session get a `thread.session.set` that changes nothing every 5 seconds. These commands account for 2.0M of 2.88M receipt rows.
- **Codex version check.** `S/codex/codexVersionCheck.ts:27` uses `spawnSync` with a 4-second limit on every local Codex start, blocking every other stream in the process.
- **Font request.** `apps/web/index.html:8-13` loads DM Sans from Google in a render-blocking stylesheet. The desktop window appears only on `ready-to-show`, so a stalled network delays it.

## Goals

- After an update, one fresh baseline is captured from live data without a long replay. Later baselines are verified by replaying only the events since then.
- After release, open deletions finish and the event-log floor advances.
- A failed verification logs which tables and columns differ, without logging any content, and does not retry more than a few times a day.
- A change to projection rules or baseline tables cannot pass tests without a decision about the replay version.
- Idle threads with a finished turn-control operation produce no reconcile commands.
- One stuck retention item no longer costs 120 seconds on every pass.
- Starting a Codex session does not block the event loop, and app start makes no request to Google Fonts.

## Non-Goals

- Repairing historical differences row by row, or replaying old events with old rules (see Settled Decisions).
- Settling retention on `thread.deleted`. That would undo a deliberate rule in the September retention plan.
- Running "Compact database". It stays confirmed by the user.
- Checkpoint-ref and worktree-metadata cleanup on delete, deferred by `docs/plans/2026-08-29-rust-resource-cleanup-executor-plan.md`.
- Changing `areSessionsEqual` (see Settled Decisions).
- Follow-ups that need their own plans: desktop bootstrap order, throttling the liveness write, sidebar work per streaming delta, deferred Markdown parsing, route splitting.
- `ProviderCommandReactorSessionOps.admission.ts:51` and `apps/web/src/components/git/BranchToolbar.workspace.logic.ts:29` also treat finished operations as active. Fixing them changes visible behaviour, so they are recorded here as a follow-up only.

## Current State

- **Capture and hash.** `S/persistence/Layers/ProjectionBaselines.capture.ts` serialises rows with sorted keys and orders them by text. `makeBaselinePayloadHasher` in `S/persistence/ProjectionBaselineRows.ts` hashes tables in `PROJECTION_BASELINE_TABLES` order.
- **Verification.** `S/orchestration/Layers/ProjectionPipeline.baseline.workspace.ts` copies and restores the verified baseline into `<stateDir>/projection-baseline-verification/<candidateId>.sqlite`, replays events, and compares digests. `makeProjectionBaselineOperations` in `ProjectionPipeline.baseline.ts` runs one verification at a time under a semaphore. A mismatch deletes the candidate; `markRejected` ignores its detail argument and nothing logs it.
- **Retry.** `ProjectionPipeline.baseline.coordination.ts` waits 15 minutes after any failure, with no growth. Two coordinators share one set of baseline operations and its semaphore.
- **Candidate conditions.** `createCandidate` in `ProjectionBaselines.ts` captures live rows and the event frontier in one transaction, and only when every projector is at the frontier and no thread's organisation age is pending.
- **Startup backfill.** `ProjectionPipeline.usageEstimateBackfill.ts` rewrites message token estimates after start. A baseline captured before it finishes would not match later.
- **Worktree identity.** `S/persistence/Layers/ProjectionThreads.identity.ts` reads the folder from disk while projecting, and fails if it is missing. A replay after the folder was removed would fail or differ. No thread in the inspected database has a worktree, so this has not been observed.
- **Queue release.** `S/orchestration/QueuedPromptFlush.logic.ts` treats every `thread.session.set` command as a trigger for releasing queued prompts, even one that emits no event.
- **Retention.** `S/retention/Layers/ThreadRetention.direct.ts` dispatches each outstanding item and waits up to 120 seconds for it, one at a time, up to 250 per pass.
- **Migrations.** `S/persistence/Migrations.base.ts` and `Migrations.ts`; the latest is 215.
- **File sizes.** The limit is 400 lines. `ThreadRetention.direct.ts` is at 394, `ProviderRuntimeIngestion.ts` at 381 and `ProjectionPipeline.baseline.workspace.ts` at 384, so additions there go in new sibling files.

## Settled Decisions

Do not reopen these without new evidence.

1. **Start a fresh baseline when the rules change.** The first baseline captured under a new replay version is accepted from live data without replaying old events, once it has been shown to restore exactly. This is called sealing below.
   - _What it gives up:_ once per rule change, live data is trusted. A projection error already in live data would be kept, and events before it could then be trimmed.
   - _Why it is acceptable:_ live data is what the user already sees. A replay with different rules cannot check it. The current baseline was accepted the same way. Within one version, every later baseline is still checked by a real replay.
   - _Rejected:_ repairing baseline 620 row by row, which needs a new repair after most updates; and keeping old projector rules for old events, which means maintaining two projectors.
2. **Compare only what events produce; store everything.** Columns written outside events stay in the stored baseline, because it is the only recovery copy. They are left out of the comparison only.
3. **Leave applied migrations alone.** Migrations 168, 169 and 199 keep their current behaviour.
4. **Fix the reconcile loop in thread selection only.** Filtering unchanged `thread.session.set` commands everywhere could stop queued prompts being released.
5. **Keep retention's settle rule and serial dispatch.** Only the repeated waiting goes.
6. **Keep the Codex check on every start,** uncached, so an upgraded or replaced binary is still noticed.

## Phases

### Phase 1: Name the mismatch and build the gate

**Depends on:** nothing. Safe to ship alone.

1. **Per-table digests.** Extend `makeBaselinePayloadHasher` to also produce a digest per table, leaving the overall digest byte-identical. Existing stored hashes must still match.
2. **Mismatch report.** Add `S/orchestration/Layers/ProjectionPipeline.baseline.mismatch.ts`. When the digests differ, and only then:
   - find the tables whose digests differ;
   - copy the candidate's rows for those tables into the workspace with the paging in `copyBaselinePayloadRows`. Never read the live database inside a workspace transaction;
   - match rows by primary key (`thread_id` and `turn_id` for turns) and count, over all differing rows and in pages, the rows only in the candidate, the rows only in the replay, and the differences per column.
3. **Log it.** `verifyCandidateInWorkspace` logs one warning, `projection baseline replay mismatch`, with the candidate id, sequences and that report. Never log cell values, titles, paths or message text. If building the report fails, log that and still reject the candidate as today.
4. **Back off after a mismatch.** In `makeProjectionBaselineOperations`, which both coordinators share, remember mismatches in memory against the current source baseline.
   - Only a `false` result from `verifyCandidate` counts. The early `false` in `verify` for a candidate that is no longer newer does not.
   - Wait 15 minutes, then 1 hour, 6 hours and 24 hours before the next attempt, using Effect's `Clock`.
   - While waiting, fail with a specific persistence error naming the next attempt time, and capture no candidate. A new source baseline or a restart clears the wait. Other failures keep today's 15-minute wait.
   - Cleanup and trimming stay blocked while waiting, as they are today. If the difference is permanent, they stay blocked until a fix ships.
5. **Copy harness.** Add `S/orchestration/Layers/ProjectionPipeline.baseline.copyHarness.test.ts`, modelled on `S/persistence/Layers/EventLogMaintenance.copyHarness.test.ts`:
   - skipped unless `BIGBUD_BASELINE_COPY_DB` is set, and refuses live databases through `refuseLiveDatabase`;
   - uses a state directory next to the copy, outside `~/.bigbud`, and an explicit timeout of 2 hours;
   - migrates the copy, runs the startup backfills, then asks for a verified baseline at the current frontier;
   - prints the duration and any mismatch report, and reports "no candidate could be created" separately from a mismatch.

**Exit criteria:** focused tests pass. On a copy of the real database the harness reports a mismatch covering at least `projection_turns`, `projection_threads` and `projection_thread_activities`. Classify every column it names: caused by a rule change (sealing covers it) or written outside events (add it to the list in Phase 2, step 4).

### Phase 2: Seal a fresh baseline when the rules change

**Depends on:** Phase 1. This phase has the largest effect.

1. **Replay version.** Add a `PROJECTION_REPLAY_VERSION` constant beside `PROJECTION_BASELINE_FORMAT_VERSION`. Migration 216 adds a nullable `replay_version` column to `projection_baselines`; existing baselines stay null. `createCandidate` stores the current version, and the repository returns it.
2. **Seal or verify.** In `verify` (`ProjectionPipeline.baseline.ts`), after the existing sequence checks:
   - If there is no verified baseline, or its replay version is not the current one, seal. First prove the candidate restores: call `verifyCandidate` with the candidate as its own source. That restores it into a workspace, replays nothing because the cursor starts at the candidate's sequence, and compares digests. Only then call `markVerified`, with `verification_detail` set to `sealed`, and log one info line with the sequence and both versions. If the check fails, reject the candidate and keep the old baseline and its events.
   - Otherwise replay as today.
   - `createCandidate` may replace an existing row at the same sequence only if it is an unverified candidate with another replay version. It returns a verified row unchanged, and sealing waits for the next sequence.
3. **Wait for startup backfills.** This applies to every candidate, sealed or not. Create none while:
   - `projection_usage_backfill_state.completed` is 0; or
   - any message has no token estimate or an old estimator version. Test the rows, because the estimate's `completed` flag can still be 1 from an earlier run.
   - Log "waiting for backfill" as its own reason; it is not a mismatch and does not lengthen the backoff. A failed backfill is only logged today (`OrchestrationEngine.ts`), so retry it with a bounded backoff; otherwise it would block baselines until a restart.
4. **Leave non-event data out of the comparison.** Before `captureDigest` in the workspace, and with the candidate's values read before any workspace transaction:
   - **Columns.** Add `PROJECTION_BASELINE_LIVE_ONLY_COLUMNS` to `S/persistence/ProjectionBaselineSchema.ts`, starting with `projection_threads`: `latest_terminal_activity_at`, `worktree_canonical_path`, `worktree_device` and `worktree_inode`. Overwrite them in the workspace with the candidate's values for the same `thread_id`.
   - **Purged threads.** `S/deletion/Layers/SoftDeletedThreadPurge.ts` removes old soft-deleted threads without an event. If a workspace thread has `deleted_at` set and is not in the candidate, remove it with the same `deleteById`. Do the same for a thread whose project no longer exists in the workspace, because `deleteProjectDependents` in `S/deletion/Layers/ProjectDeletion.sql.ts` removes such leftovers after `project.deleted`. Any other missing thread is still a mismatch. `EntityPurge` also deletes and edits projection rows directly, but only tests use it at this commit; list it as a writer that needs a decision before it is wired in.
   - **Restore.** Never overwrite these columns on a live row that already exists. A row that has to be recreated gets the stored values, so worktree identity is not lost.
   - **Disk.** In a workspace, worktree identity is not read from disk. Provide it as a service that the workspace layer replaces with one returning null. Live behaviour does not change.
5. **Guards.** Add tests that fail with an explanation when:
   - a migration above 216 writes to, or adds a column to, a table in `PROJECTION_BASELINE_TABLES` and is not in a reviewed list that says "version raised", "live-only column" or why neither applies;
   - the fingerprint of the code that decides stored values changes. Use an explicit file list: `ProjectionPipeline.projector*.ts`, their local non-type imports, and the baseline-table repositories with their helpers (including `ProjectionTurns.failedStart.ts`, `ProjectionThreads.organization.ts`, `ProjectionUsageCodex.reducer.ts` and `usageObservable.ts`). Updating it means raising the version, or stating that stored rows do not change;
   - a file outside the projectors writes to a baseline table, by SQL or by calling a mutating method of a projection repository, and is not in a reviewed list. Start that list from today's writers.
6. **Golden replay test.** Replay a fixed event log that covers every projected event type and compare the digest with a recorded one. It catches a rule change that the fingerprint list misses.

**Exit criteria (decision gate), all required:**

- **Copy of the real database:** the harness seals a baseline without replaying old events, and the restore check inside sealing passes.
- **Real events after sealing:** run the new build on the development state directory, let it seal, then create a thread, complete turns with two providers, answer an approval, use a terminal, archive a thread and delete one. The next baseline must verify by replay.
- If either fails, use the mismatch report to find the cause and fix it here. Do not weaken the comparison.

### Phase 3: Remove leftover verification files

**Depends on:** nothing. Ship with Phase 2.

1. Before sealing or verifying candidate N, inside the existing verification semaphore, remove files in `projection-baseline-verification/` named `<digits>.sqlite`, with or without `-wal`, `-shm` or `-journal`, whose number is not N. A workspace can only ever be resumed by its own candidate, and `backend.lock` allows one backend per state directory.
2. Ignore every other name, directories and symbolic links. A failed removal logs a warning and never fails verification.
3. Put this in a new sibling file beside `ProjectionPipeline.baseline.workspace.ts`.

**Exit criteria:** tests show older files removed, the current candidate's resumable file kept, and unrelated names untouched.

### Phase 4: Stop avoidable background work

**Depends on:** nothing. Each item is its own commit.

1. **Reconcile loop.**
   - Add `hasActiveTurnControlOperation(thread)` to `S/orchestration/QueuedPromptPolicy.logic.ts`, using `terminalTurnControlStates`.
   - Use it in `ProviderRuntimeIngestion.periodic.ts:87`, in the error-session check at `ProviderRuntimeIngestion.ts:268`, and in `OrchestrationEngine.residency.ts:60`, where a finished operation currently keeps an idle thread in memory for good.
   - `ambiguous` and every other unfinished state still count as active.
2. **Retention waits.**
   - Items still `selected` are dispatched and get the full wait, as today.
   - For items already past `selected` when the pass starts, read `readCleanupState` first. While it is `pending`, do not dispatch or wait; count the item as pending. Any other state continues through the existing dispatch and settle path. The item's status is saved in the same transaction as the accepted command, so no request is lost.
   - A pending result still defers the run for 30 seconds with `cleanup_pending`. The legacy-subtree path does not change.
   - Move the wait choice into `ThreadRetention.direct.settle.ts` to stay under the line limit.
3. **Codex version check.**
   - Add an async check to `codexVersionCheck.ts` that shares argument building and result interpretation with the existing one: same errors, 4-second limit and Windows shell behaviour.
   - Use it in the local branch of `startCodexAppServerProcessAsync`. If the signal aborts during the check, do not spawn.
   - Keep the synchronous function for its existing direct callers, and update the module mocks that list exports.

**Exit criteria:** focused tests pass, and each change has a test that fails without it.

### Phase 5: Load DM Sans locally

**Depends on:** nothing.

1. Remove the stylesheet and both `preconnect` links from `apps/web/index.html`.
2. Add a CSS file with two `@font-face` rules for the bundled files in `apps/web/src/assets/fonts/`, imported from `apps/web/src/index.css`. Use `font-display: swap`, weight `100 800` upright and `300 800` italic. These match today's request, so heavier text does not change. Both files contain the `opsz` and `wght` axes.
3. Leave `HtmlRenderFrame.document.ts` alone. Its inlined copies serve a sandboxed frame that cannot load app URLs.

**Exit criteria:** the built app requests nothing from `fonts.googleapis.com` or `fonts.gstatic.com`, and text looks the same.

## Risks And Decision Gates

| Risk                                                                                      | Handling                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sealing keeps an existing error in live data                                              | Happens once per rule change, is logged, and later baselines are replayed. Back up the database before the first run of the new build                                                                                                           |
| A difference nobody has found yet                                                         | The gate uses real events. Afterwards the log names the column, and backoff limits the cost to a few runs a day instead of constant load                                                                                                        |
| Moving a Muse thread deletes its session row directly (`ProjectWorkspace.museArchive.ts`) | Low risk: the same transaction normally writes a `thread.session-set` that recreates the row. A difference is possible only without that event, or if the old row held native session ids the upsert does not write. Keep it in the writer list |
| Developers skip raising the version                                                       | The fingerprint and migration tests fail until someone decides                                                                                                                                                                                  |
| A baseline is captured on a busy database                                                 | No new cost: today's code captures a full candidate on every attempt                                                                                                                                                                            |
| Trimming starts on about 850,000 events after the first success                           | Event-log maintenance already works in bounded batches that back off under load. Watch `longest_batch_ms`                                                                                                                                       |
| Queued deletions finish in a burst                                                        | Existing limits stay: pruning 10 per tick, one cleanup plan per tick                                                                                                                                                                            |
| Trimmed events cannot be restored                                                         | Existing behaviour. Back up the database before the first run of the new build                                                                                                                                                                  |
| Low disk space during verification or copying                                             | A workspace has needed about 0.4–1.1 GB. A copy needs room for the whole database. Check free space first and do not let it fall below 10 GB. With 27–28 GB free, a backup and a test copy do not both fit: put one on another disk             |

**Rollback.** Phases 1, 3, 4 and 5 revert as code. Migration 216 is forward only: older builds refuse a newer schema (`Migrations.downgradeGuard.ts`), so going back means restoring the backup.

**What stays the same.** The database file does not shrink until the user runs "Compact database", because it predates incremental auto-vacuum. I expect simple statements to queue less once verification stops running half the time, but that link is not proven.

## Testing And Validation

Run focused checks only. Ask before any full suite or workspace-wide check. Never run `bun test`.

| Phase | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Overall digest unchanged for existing fixtures. Report names the right table and column for a changed, a missing and an extra row, including a rare column among many common ones. No cell values in the log. Backoff grows, clears on a new source baseline and creates no candidates while waiting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2     | An old-version or missing baseline is sealed without replaying old events, and the next one is replayed. A candidate that does not restore is not sealed, and the old baseline and events remain. A tampered live row is rejected. No candidate is created before backfills finish, and a failed backfill is retried. Terminal use, a removed worktree folder a purged soft-deleted thread and a leftover thread of a deleted project do not cause a mismatch; a missing ordinary thread does. Restore keeps live-only values on existing rows and worktree identity on recreated ones. Deletions covered by a sealed baseline are pruned. Tests using the real pipeline run `backfillUsageContributions` first, and those expecting a replay from nothing start from a sealed baseline. Each guard fails on a sample bad change |
| 3     | Old files removed, current one kept, unrelated names and links ignored, removal failure tolerated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4     | Finished operations are not selected and unfinished ones are. An error session with a finished operation keeps its error visible. An idle thread with a finished operation can leave memory. Retention waits once per new item, not per pass. A pending item causes no dispatch, and later new items are still dispatched when an earlier one is stuck. The Codex check leaves the event loop free, and an abort prevents the spawn                                                                                                                                                                                                                                                                                                                                                                                              |
| 5     | Built `index.html` and CSS contain no Google Fonts URL. Visual check in light and dark, regular, bold and italic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Commands:

```sh
bun run --cwd apps/server vitest run <changed test files>
bun run --cwd apps/web vitest run <changed test files>
bun run --cwd apps/server typecheck
bun run --cwd apps/web typecheck
bunx oxfmt --check <changed files>
bunx oxlint --report-unused-disable-directives <changed files>
```

**Running the gate.** Quit bigbud or use SQLite's `VACUUM INTO` to make a consistent copy in a new directory outside `~/.bigbud`; never copy the `.sqlite` file alone while the app runs. Before Phase 2 a run takes 15–35 minutes; after it, sealing copies and checks the baseline once with no event replay, so it should be much shorter. Record the time. Delete the copy afterwards: it holds private conversations.

```sh
BIGBUD_BASELINE_COPY_DB=<copy>/state.sqlite bun run --cwd apps/server vitest run \
  src/orchestration/Layers/ProjectionPipeline.baseline.copyHarness.test.ts
```

**After installing the new build,** compare with the figures under Problem:

- `projection_baselines` has a row with detail `sealed` soon after the first deletion or maintenance pass, then a newer verified row without it.
- Unpruned proofs and open intents fall over the following hours.
- `floor_sequence` advances.
- New `provider-runtime-session-reconcile` receipts appear only for threads with a running turn or an unfinished operation.
- Later verification runs replay only events since the last verified baseline, so they take far less than 15 minutes.

## Acceptance Criteria

- [ ] The copy harness reports a mismatch before Phase 2 and seals after it, on fresh copies of the real database.
- [ ] On the development state directory, a baseline taken after sealing verifies by replay.
- [ ] A mismatch log names tables and columns and contains no user content.
- [ ] Repeated mismatches back off to one attempt a day.
- [ ] The three guard tests are in place and each is proven to fail on a bad change.
- [ ] Only the current candidate's files remain in the verification directory after a run.
- [ ] An idle thread with a finished turn-control operation creates no reconcile receipts over 60 seconds.
- [ ] A retention pass over items dispatched earlier does not wait 120 seconds per item.
- [ ] No synchronous process spawn remains on the local Codex session start path.
- [ ] The app starts without contacting Google Fonts.
- [ ] Focused tests, type checks, formatting, lint and the 400-line limit pass for every changed file.

## Plan Validity

- **Based on:** the branch, commit and installed version above. At inspection the worktree had uncommitted changes in `CompactComposerControlsMenu.tsx`, its browser test and several plan files. They belong to other work and must not be touched.
- **Recheck before starting if:** a migration 216 already exists (take the next free number and adjust the guard), a newer verified baseline exists, or the baseline capture or replay code changes.
- **Database figures** are a snapshot from 22 December 2026 and will drift.

## Handoff Notes

- **Order:** Phase 1, then 2 and 3 together, then 4 and 5 in any order. Phase 1 alone already limits the repeated runs; Phase 2 restores cleanup and trimming.
- **Commits:** one per phase, and one per item in Phase 4. Each commit and push needs the user's fresh approval, with no AI attribution.
- **Worktrees:** do not create one. Work on the current branch.

## Review Record

- **Self-review:** two passes, for requirements coverage and execution readiness.
- **Independent review:** two of two requested rounds completed. Round 1 showed that repairing the old baseline row by row would not work and led to sealing. Round 2 supported sealing and asked for ten corrections, all applied.
- **One deviation from round 2:** it proposed leaving soft-deleted threads out of every baseline. This plan keeps them stored and removes purged ones from the workspace before comparing, so the recovery copy stays complete and capture does not change.
- **Added in the final self-review:** the leftover-thread rule for deleted projects and the `EntityPurge` note in Phase 2, step 4.
- The round 2 corrections and that addition have not been independently reviewed again.

## Open Questions

None block the work. The Phase 2 gate tests the remaining uncertainty, whether every rule in use today replays cleanly.
