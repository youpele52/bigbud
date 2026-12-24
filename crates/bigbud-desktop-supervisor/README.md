# bigbud desktop supervisor

This crate provides the provider-neutral, bounded delivery coordinator used by
the packaged desktop runtime. When the verified native binary is present,
`apps/desktop` supplies its path and the packaged server launches it through
`DesktopSupervisorOwnerClient` in supervisor mode. The supervisor owns bounded
child-process delivery state and transport reliability; it does not own
threads, projects, provider sessions, credentials, or canonical history.

The TypeScript server and SQLite remain the canonical domain authority. They
provide orchestration events, verified application-ACK cursors, replay data,
and user-visible connection state. On supervisor failure, the server fences
the old generation, restarts and reattaches within a bounded recovery budget,
then replays from the verified cursor. An unavailable replay suffix or
exhausted recovery budget is surfaced as a fenced fallback; it does not permit
an unsafe supervisor switchback.

The [server configuration](../../apps/server/src/desktop-supervisor/desktopSupervisorConfig.ts) selects the runtime mode:

- `BIGBUD_DESKTOP_SUPERVISOR_ENABLED=0` selects `direct-unmanaged`, even when packaged.
- Packaged desktop enables supervision by default. A standalone server uses `direct-unmanaged` unless `BIGBUD_DESKTOP_SUPERVISOR_ENABLED=1`.
- With supervision enabled, an existing `BIGBUD_DESKTOP_SUPERVISOR_BINARY` path selects `supervisor`. A missing or nonexistent path selects `fallback-fenced`.

The [server](../../apps/server/src/desktop-supervisor/desktopSupervisorProtocol.ts) advertises protocol 1.5 and requires at least minor 3 within major 1. Version 1.5 adds link state and milliseconds since the last owner frame to metrics snapshots. Treat unspecified state from older supervisors as unknown.

The [framed stdin/stdout protocol](../../protocol/desktop-supervisor/v1.proto)
defines the handshake, consumer generations, replay cursor, acknowledgements,
timeouts, duplicate handling, and bounded queues. Since protocol 1.4 the
supervisor fills `Heartbeat.suspended_millis` when it echoes a heartbeat: the
total time the machine has spent suspended since boot (Linux
`CLOCK_BOOTTIME - CLOCK_MONOTONIC`, macOS `mach_continuous_time -
mach_absolute_time`, Windows `QueryInterruptTime - QueryUnbiasedInterruptTime`).
It is sleep evidence only; the TypeScript server decides what a jump means.
Signing, notarization,
native artifact publication, and broad release or soak certification remain
external release gates and are not established by this crate alone.
