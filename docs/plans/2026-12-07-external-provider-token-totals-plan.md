# External Provider Token Usage

**Date:** 8 December 2026  
**Status:** Implementation in progress; focused validation pending  
**Authority:** Latest user direction supersedes the earlier official-only local format restriction and the prior no-majority implementation gate.

## Goal and scope

Add an opt-in, read-only view of local provider usage to both Usage presentations while keeping bigbud's internal ledger as the default and fully separate. Use the existing bigbud time-series charts when timestamped records are available. For aggregate-only data, show provider-reported token totals in the split view, without inventing timestamps, adding an internal ledger, or treating lifetime totals as belonging to a selected range.

The original plan qualified five local sources: Claude Code, Codex, Muse, Pi, and OpenCode. The latest user direction supersedes the earlier provider exclusion and expands local coverage to Cursor agent transcripts and Copilot persisted session-shutdown metrics. Implement independent, narrowly scoped readers; do not transplant upstream code. Provider records and normalized results remain local to the desktop process and are never written to bigbud's accounting store, uploaded, or exposed to remote clients.

The local-device cohort is deliberately not described as an account-wide or billing total. Cursor account/team reporting remains excluded. Devin is included only as unavailable unless a safe local token counter is verified; Devin ACUs are never converted. CLIProxy remains unavailable unless a qualified safe local source is found; do not consume its queue, read credentials, or connect to its network services. No provider endpoints or credentials are used.

The requested `vorssaint-utils` reference `d24527c` has a changelog-only diff, but its tree includes Cursor reader/transcript-access and Copilot reader sources. Their format semantics were consulted as evidence only; no code was copied. Copilot fields were independently checked against the installed documented SDK session-event types. Devin CLI `3000.16.16` exposes no usage/token-counter command in its local help, so its status remains unsupported/unavailable.

## Required behavior

- Keep the existing bigbud internal usage dataset exclusive and unchanged; default selection is bigbud/internal.
- Put one accessible, right-aligned segmented selector in both the full Usage page header and compact Usage panel header. External mode must not replace subscription limits or alter their semantics.
- Require explicit, read-only privacy consent before the first local source read. Consent describes which local sources may be inspected and what is not collected. Opting out stops future reads and clears in-memory external results. Unsupported browser/remote contexts do not read local files.
- Read only the qualified local sources: Claude Code, Codex, Muse, Pi, OpenCode, Cursor agent-transcripts, and Copilot `session-state/*/events.jsonl` shutdown events (including documented `COPILOT_HOME`). Bound traversal, file sizes, records, parse work, and response size. Reject symlink/path escapes and changed files. Parse only bounded response metadata needed for usage extraction; discard raw line content immediately and retain normalized token records only in memory. Never access provider credentials or transmit source text, prompts, or tool payloads.
- Normalize only actual provider token counters, based on the source's schema. Deduplicate stable record IDs and replayed cumulative snapshots; do not assume cache counters are disjoint from input or sum counters twice. Reject invalid/overflow values and mark incomplete coverage.
- For reliable timestamped records, apply the selected range and use existing token time-series visualization. For aggregate-only/lifetime sources, do not synthesize buckets or place lifetime values in a selected finite range; expose aggregate totals only in the provider split view and identify their period/scope. Mixed timestamped and aggregate sources show the timestamped subset in trend and disclose excluded aggregate coverage; never double count or merge lifetime into a range.
- Missing sources are not zero. Explicitly reported zero is a value. Show concise source coverage, including partial/unavailable/incompatible records and scope. No provider picker, import workflow, or additional provider inventory/card is required.
- Show cost only when sources report true matching-period charges, using a line for one provider and bars for two or more; omit otherwise. Do not infer price from tokens or include estimated/model-list-price costs.
- Show an external-only footer warning that source coverage and accounting differ and values are not a combined billing ledger.
- Preserve subscription limits, internal charts, existing accounting, and internal-data behavior.

## Architecture and security boundary

The desktop main process is the only allowed local-file reader. Use authorized main-window IPC with typed, bounded normalized summaries; do not expose paths or raw source records to renderer code. Keep external data separate from `server.getUsageSummary` and all internal persistence. Consent is persisted as an explicit opt-in setting; the renderer never triggers a read before consent. Remote/mobile/browser-only contexts retain the internal view and do not call local-reader IPC.

Use the pinned upstream reader implementations as schema/normalization evidence, not as imported dependencies. Read only their specific usage record fields, independently validate each value and timestamp, and explicitly adapt provider-specific counter semantics. Do not use upstream account/API requests, private endpoints, credentials, or cross-device history.

## Implementation sequence

1. Update contracts and desktop IPC for opt-in, consent, and normalized external summaries; reject unauthorized renderer roles and unsupported contexts.
2. Implement bounded source-specific readers for Claude Code, Codex, Muse, Pi, OpenCode, Cursor, and Copilot, with synthetic-only fixtures and tests. Devin and CLIProxy remain explicitly unavailable without safe local token sources. The readers adapt pinned t3 usage fields and source-specific counters; duplicate Claude blocks use max-per-counter deduplication, Codex response records require stable response IDs. For an identifiable root session with only cumulative totals, use its highest valid total once in All-range splits. Exclude ambiguous forks, copied history, and snapshots that would overlap response records. Muse is currently limited to the default `~/.muse/sessions` location; SDK-discovered custom homes remain a coverage limitation.
3. Add external-only aggregation that separates timestamped records from aggregate/lifetime totals, applies selected ranges only to timestamped records, and retains partial/stale status without erasing prior successful data on transient errors.
4. Add the right-aligned shared selector and render existing time-series/split chart components from the external dataset only. Preserve internal defaults, subscription limits, and coverage/footer disclosures.
5. Validate focused tests, source/test file lengths (400 lines max), format, lint, and configured package typechecks. Never run `bun test`; repository/workspace-wide checks require fresh user approval.
6. Review security boundaries, source-specific counter rules, range handling, preserved behavior, and final validation evidence.

## Acceptance criteria

- [x] Internal usage remains the default and mutually exclusive; subscription limits and the existing internal ledger remain unchanged.
- [x] Both Usage presentations have the accessible, right-aligned selector; first enable asks for consent, provider reads wait until acceptance, and opting out clears normalized in-memory snapshots and cancels active work.
- [x] Local access is limited to authorized desktop main-window IPC; browser/remote roles cannot read local sources, and renderer responses contain no paths or raw records.
- [x] All seven qualified local readers are implemented. Cursor reads only explicit counters from `.cursor/projects/**/agent-transcripts/*.jsonl`; account/team sources are excluded. Copilot reads only persisted `session.shutdown` metrics from `.copilot/session-state/**/events.jsonl` or documented `COPILOT_HOME`; it is aggregate-only, excludes active/unclosed sessions, appears in All-range provider splits only, and is never attributed to a chart timestamp or finite range. Devin CLI `3000.16.16` exposes no local token counter in help; ACUs are not converted. CLIProxy queues, credentials, and network endpoints are not read.
- [x] Timestamped records are range-filtered and use the existing trend chart; aggregate-only test data is split-only with no invented activity timestamps or finite-range attribution.
- [x] Missing, partial, explicitly-zero and available-source coverage are distinguished; duplicate Claude blocks use max-per-counter deduplication and duplicate stable response IDs are not summed.
- [x] No cost values are currently qualified as true matching-period charges, so cost visualization is omitted. Both external views disclose that provider values are local source reports, not a combined billing ledger.
- [x] Synthetic tests cover parsers, normalized counters, bounded scans, symlink rejection, deduplication, range aggregation, consent/opt-out, source isolation, both UI views, empty/aggregate/zero cases and IPC authorization. OpenCode's read-only worker-backed database path is covered by a synthetic SQLite runtime fixture after the desktop bundle build.
- [x] Authored and materially changed code/test files are within 400 lines; focused formatting, lint, type, tests and the desktop bundle check pass.

## Explicit exclusions

No bigbud usage-ledger changes, subscription-limit changes, provider login/credentials, network calls, undocumented endpoints, account-wide claims, Cursor dashboard/API usage, Devin ACU conversion, CLIProxy queue/credential/network access, provider-data import/download controls, raw log persistence, remote-client access, or inferred token/cost data.

## OpenCode: progressive large-database reads

**Acceptance criteria:** Admit an existing regular, non-symlink database regardless of its total size. Keep it read-only and do not add indexes, vacuum it, or copy it. Bound the work of each query by candidate rows examined, not the number of matching responses. Run one batch at a time outside the desktop main thread. Use a matching creation-time index for the selected range when available; otherwise continue a bounded keyset scan without assuming row IDs are ordered by timestamp.

Return the other providers independently of OpenCode. Publish partial totals as progress is made, checkpoint only in memory, and stop scanning when the requested range is complete. A visible full page and side panel must share the work. Pause when neither needs it, resume when shown, and invalidate pending results on opt-out. Repeated reads must not double-count; a changed or replaced database must not retain stale contributions. Preserve the existing privacy gate, quota cards, and internal ledger.

**Verification:** Use synthetic databases, including a sparse file larger than the removed cutoff, matching rows outside the first page, out-of-order timestamps, and a database replaced during a scan. Check exact final range totals, partial progress, bounded memory/work, visibility changes, cancellation, and repeated refreshes. Validate the packaged worker and both Usage surfaces; do not use private provider records as fixtures.

### Scan and presentation cadence

The desktop process schedules bounded SQLite pages for the ranges that visible Usage views need. A view requests the initial summary, announces its visible range, and listens for progress; it does not pace the SQLite read. Both Usage surfaces share one worker. The worker keeps at most one read-only database connection, closes each read transaction before reporting its batch, and reopens the connection when the database path or identity changes. Publishing chart updates is paced separately from reading pages. Hidden surfaces release their leases. An opt-out invalidates the scan and clears local results.

A paired synthetic worker benchmark used the same populated 1 GiB SQLite fixture and exact-count assertions in both orders. The 7-day range (three pages) took 77–81 ms with worker-per-page reads and 39 ms with the persistent worker. All history (132 pages) took 4.11–4.24 s versus 1.00 s. These are local worker measurements, not guaranteed UI timings. The app’s 50,000-unique-record limit per range remains separate from the worker’s ability to read the whole fixture.

### Local history token accounting

Use the provider's valid reported total when available, including an explicit zero. Attribute only known, non-overlapping categories to input, cache, or output. Keep any unattributed remainder in **Unsplit usage**; conflicting parts never increase a reported total. Without an explicit total, use only counters that the source defines as additive. Coverage details explain the source and show available ambiguous counters as individual observations, not extra tokens. Session aggregates without reliable event timing remain limited to All-range splits. These rules do not change bigbud's internal ledger or Subscription limits.
