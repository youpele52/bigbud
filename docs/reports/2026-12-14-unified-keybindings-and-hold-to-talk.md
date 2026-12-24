# bigbud shortcuts and hold-to-talk — implementation evidence

14 December 2026 · [Plan](../plans/2026-12-14-unified-keybindings-and-hold-to-talk-plan.md) · [User guide](../KEYBINDINGS.md#voice-shortcuts)

## What to try first

In the desktop app, open **Settings → Voice**. Existing enabled profiles must choose **Use Hold** or **Keep Toggle**. **Later** leaves keyboard activation inactive. Use **Practice shortcut** before trying dictation; practice checks delivery without opening the microphone. Check **Settings → Keybindings** for overlapping app actions. A suggested alternative is not reserved until registration succeeds.

Hold uses the main key: releasing V ends Option+V or Alt+V. Click controls remain toggles. A separate local shortcut helper can keep responding while the speech model loads. A held recording needs a fresh matching confirmation to start and to continue; an unanswered challenge expires after 1.5 seconds, and a hold has a five-minute ceiling. These are safety bounds, not measured recording latency.

## Decisions and evidence

- TypeScript resolves app shortcuts synchronously. Server and renderer share the parser, stock commands, modifier matching and condition evaluation. Rust owns OS registration and release evidence. No WebAssembly runtime, general keystroke stream or server-controlled global registration was added.
- Chromium microbenchmark: five warmup batches and 40 measured batches of 1,000 mixed events. Median/p95 batch averages in microseconds per event: 37 rules, 4.0/4.1 before and 4.5–4.6/4.6–4.7 after; 256 rules, 17.3/18.3 before and 18.3–18.5/18.7–19.0 after. Three post-change runs stayed within the 20% budget. This measures the resolver, not physical latency, allocations, or an alternative Rust or WASM implementation.
- On this Mac, two isolated helper processes competed for Control+Option+Shift+F19. The first registered it, the second reported a conflict, and the first rolled back a staged mode change. This proves neither universal conflict detection nor background delivery. No microphone or real user shortcut was required.
- App edits compare the original file revision. Preserve unresolved `.conflict` copies for manual comparison. Do not delete them just to unblock a save. For downgrade, **Export disabled copy** writes `voice.json.v1-disabled` beside `voice.json`, without replacing the live profile. Keep the current profile backed up separately and use the disabled copy only in an isolated older profile. Never restore an enabled legacy profile automatically.

## Review and fixes

1. Independent reviews identified concurrent preference and keybinding edits and logging of invalid entries. Writes now check displaced data, and server diagnostics omit invalid source content. Startup already supplied a no-op save callback; an explicit pending-profile guard and regression test now protect that behavior. A committed mode change cannot use staged rollback: the helper rebinds the previous mode under a new generation if saving fails. The controlled Mac probe also passed that restoration sequence.
2. A revision change during shortcut recording could silently drop an edit. The editor now stops recording and explains why. Chromium covers that case. Platform-specific overlap no longer flags a Mac-only rule on Linux. Toggle practice now requires a native release event instead of inferring release from an unavailable key-state query.

3. A stale save could supersede a newer reload. The editor now checks source identity and request order before applying either success or failure. Linux users see disabled Hold controls with explicit Toggle guidance. Malformed or unsupported voice profiles can export a private `voice-recovery` directory containing the original bytes and a separate disabled v2 profile. The live file is never replaced by this export.

Final integration checks also covered retaining the last valid rules on bad reloads, marking omitted defaults at the 256-rule limit, and rejecting edits that would increase the number omitted. These last changes and round-three corrections were tested, not independently reviewed a fourth time.

## Focused validation

| Scope                                      | Passed tests |
| ------------------------------------------ | -----------: |
| Shared rules / contracts                   |        8 / 7 |
| Server rules, streams, RPC and startup     |           63 |
| Desktop voice, menus and authorization     |          126 |
| Renderer unit / Chromium                   |     110 / 52 |
| Mobile configuration                       |            6 |
| Rust voice crate, all targets on this host |           52 |

**424 focused tests passed.** Repeated probes and overlapping subsets are not added. The six affected TypeScript packages passed their configured typechecks. The server needed a 6 GB Node heap. A watcher-dependent regression timed out; its replacement explicitly invalidates the cache and tests disk reload, not OS watcher timing. Changed-file formatting, lint and length checks, scoped Rust formatting and Clippy, the release helper build and desktop bundling passed. Chromium logged missing `executionTargetIds` in disconnected-workspace fixtures; bundling warned about the existing Tailscale dynamic import. No workspace-wide checks ran.

## Qualification still required

macOS and Windows have selected-key observation code. Windows cross-checking stopped at the unavailable Visual Studio CMake generator. Linux cross-checking stopped at an uncached ALSA crate in offline mode. X11 global Toggle requires practice; Linux Hold is unavailable because querying the entire keyboard would exceed the selected-key boundary. There is no native Wayland portal implementation. Use in-app Toggle or click controls instead; there is no silent substitution.

Do not treat this as release qualification. Signed builds still need real press/release in both orders, held-key repeat, lost release, sleep/lock, restart, permission denial, alternate layouts, external insertion and copy fallback on the platforms in the plan. No unattended audio was recorded.
