# Reliable Mobile Access To Desktop And VPS

> **Status: Partially implemented** (28 November 2026). Existing-host recovery, gateway transports, host pairing and switching, UI corrections and signed metadata pass bounded local and synthetic checks (see the [requirement ledger](../validation/2026-11-14-mobile-full-plan-ledger.md)), and the native gateway composition landed through the [production native mobile composition plan](2026-11-17-production-native-mobile-composition-plan.md). Production activation and rollback now appear implemented from the composition plan: `bigbud mobile enable --confirm-consent | activate | stop | status | repair` in `apps/server/src/cli/cli.mobile.owner.ts` (reviewed 28 November 2026; `activate` returns `unavailable` on macOS). Remaining: qualification on a real host and phone, meaning direct VPS turn and lifecycle acceptance, activation and rollback on that host, and physical phone qualification (cellular retest, Wi-Fi/cellular transitions, 30-minute suspension, keyboard, rotation and screen reader).

**Date:** 13 November 2026
**Owner:** bigbud

## Current implementation checkpoint — 16 November 2026

The [requirement ledger](../validation/2026-11-14-mobile-full-plan-ledger.md) remains the detailed
completion record. Historical pending review statements below are superseded where later
acceptance is explicitly recorded. Two full-plan review/fix cycles, F1–F3 scope/delivery fixes,
desktop gateway D1–D4 and the later shared presentation extraction are accepted in their bounded
local scope; the whole plan remains partial. The user subsequently authorized implementation of
both plans in parallel, with remote ownership of conflicting shared seams. This supersedes the
original planning-only authorization statement below; it does not authorize deployment.

Phase exits remain open independently of browser capture counts:

The later same-verified-host, fresh-session renewal regression now has bounded root acceptance.
Twenty unchanged source files pass 75 focused tests, configured mobile types/build and four actual
App normal/StrictMode × writable/read-only fixture cases, including explicit Forget. Drafts retain
their original command and receipt authorization; replacement credentials cannot check or replay
those commands. The durable copy journal requires full authority/key/installation/origin equality.
This does not qualify real VPS deployment or physical phones. An early activation state/service
also passes nine focused tests and the configured 202-path server union; its constructor performs
no IO and an absent native adapter remains unavailable. A pure per-attempt worker now adds 17
focused passing tests for lost acknowledgements, original-attempt reconciliation, cleanup joins
and detach/revoke races. The later configured server check passes across 219 held paths and 5,505
unchanged program inputs. Native protocol execution, durable-off crash handling, assets ownership
transfer and controller attachment are still required before production activation.

| Phase | Current completion limit                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------ |
| P1    | Local diagnostics are implemented; the original cellular failure needs a physical retest.                                |
| P2    | Gateway transports and bounded lifecycle proofs pass; production activation and native qualification remain.             |
| P3    | Actual-App host pairing/switching and isolation pass synthetic checks; direct VPS turn and lifecycle acceptance remain.  |
| P4    | Existing-host and synthetic multi-host recovery pass; physical suspension/network transitions remain.                    |
| P5    | Named UI corrections and browser comparisons pass; capture totals alone do not close the full UI/accessibility phase.    |
| P6    | Signed metadata, producer, extraction and same-CAS file publication pass bounded checks; activation and rollback remain. |

- Existing-host reconnect, revocation, uncertain delivery, permission gating, shared UI,
  incremental accessibility, reader position and drawer corrections have accepted local evidence.
  The synthetic UI matrix has 180 captures; it does not establish physical phone acceptance.
- A new visual-viewport-only keyboard occlusion was reproduced and corrected. The independent
  reviewer accepted the ten-path implementation and focused actual-App, reader and drawer
  evidence; see the current requirement ledger for its bounded acceptance.
- Current-component comparison now has a fully styled 84-image baseline plus separately frozen
  menu/approval/question/native-choice/greeting corrections and 48 header/error/thread-row/empty-state captures. The stylesheet
  generation defect and mobile touch/typography gaps were corrected with focused regression
  evidence. Controlled actual ready-shell comparison passes twelve cases; greeting copy/visibility
  and native keyboard behavior have bounded evidence. Exact full-shell geometry, complete navigation,
  runtime host isolation and physical-device checks remain. The current focused ninety-case actual-App
  screen matrix passes; earlier partial fixture failures remain preserved.
- Existing-session credential replacement now has accepted final runtime isolation evidence:
  eighteen-path R3 source, 69 focused tests, configured types and unchanged normal/StrictMode
  browser runs pass. Replacement receives a fresh cache/RPC/composer owner; uncertain commands
  retain identity without replay. Actual keyed thread navigation also passes draft/receipt isolation.
  This closes that renderer regression; production multi-authority acceptance remains open.
- The original cellular failure still needs a real phone retest. Wi-Fi/cellular transitions,
  30-minute suspension, actual keyboard/rotation/screen reader and native platform/installed
  Serve qualification remain open.
- Pure authority pin/revision, state-namespace and guarded session-migration helpers are accepted;
  they do not alone activate a new session. Actual-App synthetic pairing, host switching, per-socket
  descriptor admission and legacy-session upgrade now pass five normal/StrictMode cases with
  isolated drafts and uncertain-command IDs. Source72 now has bounded integration review acceptance, preserving the earlier 119-test run
  plus 16 focused correction tests and all five unchanged browser cases. Production VPS pairing and host switching still need the remote
  plan's real authority/lifecycle plus optional mobile composition handoff. That
  handoff need not wait for all nine provider conformance rows. Signed optional artifacts,
  deployed updates and rollback remain later engineering and release work. Separate signed gateway
  and static-asset metadata/preparation now pass 36 focused tests; the shared-policy build producer and safe runtime extractor pass 73 focused tests. The same-CAS
  consent/staging journal now has bounded source review and actual Linux conflict/lost-ack evidence.
  File publication now has bounded root acceptance, 64 focused tests and actual offline Linux
  private-files/durable-CAS proof. Durable per-attempt launch permits and recorded-child exit reconciliation now have bounded acceptance, including actual Linux controller-crash/successor proof. Production activation and rollback remain unfinished.
  Owner-only pairing issuance is implemented through the remote client socket and CLI, with
  authority/origin/readiness gates; the legacy remote full-client issuance bypass is closed.
  Configured server types also pass across the later frozen 109-path union. Production settings-off acceptance now waits for durable consent revocation; guarded pairing/session records bind authority, installation, consent revision and origin. These gates do not themselves produce gateway readiness. The compiled backend also passes
  capability/help/refusal checks and `mobile pair --help` with an empty temporary home.
  Neither fixture descriptors nor
  fixture signing keys establish production readiness.
- The later source63 process composition has bounded peer acceptance, 155 focused tests passing
  (three Linux-only host skips recorded separately), and actual Linux Rust gateway/static-asset,
  private-UDS, durable-attempt and concurrent-reader proof. Final aligned owner R7 also passes
  immediate revocation, awaited child cleanup and fresh-consent reactivation. P4 and external-route
  peers in those proofs are controlled test fixtures. The direct Node child inherits the backend
  cgroup and stdin; this is not the required independent VPS gateway service. Production activation
  remains fenced pending the remote account-service lease handoff. The real idle owner and read-only
  route verifier are now wired before runtime admission consumers; idle construction performs no IO.
- Parallel mobile work is authorized for independent UI concerns. It must reproduce concrete
  gaps, reuse shared presentation and preserve the accepted recovery/receipt paths. Shared
  backend/startup files belong to the remote lead; any interference pauses that mobile slice
  until remote completion and a reviewed handoff. No placeholder authority or simulated
  production host switching may count as implementation.

## Summary

Make mobile web a reliable, lightweight client of a selected desktop or VPS backend. Share a Rust mobile gateway between host deployments, while the owning TypeScript backend retains provider execution, authentication policy, command receipts and conversation persistence. A phone connects directly to a VPS without routing through a sleeping laptop. Refresh the mobile interface to match the current desktop experience using the React implementation in `apps/web`, with touch-appropriate layouts.

This plan depends on the remote runtime. Implementation is authorized by the subsequent user instructions recorded in the current checkpoint. Network diagnostics and UI work proceed in parallel; laptop-independent VPS chat needs the remote authority/lifecycle and optional mobile composition handoff.

## Related Work

- [Remote agent installation and runtime plan](2026-11-13-remote-agent-manual-install-plan.md): prerequisite remote authority, installation, lifecycle, compatibility and provider provisioning. Its initial remote-mode mobile-unavailable rule remains until this plan explicitly enables the narrow mobile surface.
- [Mobile visual parity plan](2026-09-10-mobile-floating-chat-visual-parity-plan.md): preserve reliability constraints; rebaseline visuals against current desktop rather than treating historical screenshots as current.
- [Mobile review gap closure](2026-09-11-mobile-review-gap-closure-plan.md): consult existing regression coverage before changing recovery.
- Source: user request in the remote-agent investigation thread. Note/card lookup tools failed during this planning pass; no note or card ID is asserted.
- [Tailscale Serve documentation](https://tailscale.com/docs/features/tailscale-serve): Serve provides HTTPS access within a tailnet, not unrestricted public access.

## Problem

The user reports mobile works on the same network but fails outside it despite Tailscale. This has not been reproduced on a cellular-connected phone. Changing language cannot establish network reachability or wake a sleeping laptop.

The existing architecture also couples mobile access to a desktop-owned backend and stores one mobile session. VPS access must target the VPS authority itself. A small command payload still needs authentication, receipts, event catch-up and bounded flow control; a packet relay alone cannot guarantee safe execution.

## Goals

**Agreed network policy:** Tailscale is required on the phone and the target desktop or VPS. The phone must be signed in, connected and authorized to reach the target through the tailnet. Mobile access uses private HTTPS through Tailscale Serve, plus bigbud pairing and application scopes. Public access without Tailscale is out of scope.

- Pair and control an authorized host from cellular or another Wi-Fi network through verified HTTPS access.
- Connect directly to a running VPS while the laptop is powered off.
- Preserve uncertain-command reconciliation, approval scopes and bounded recovery.
- Use one Rust gateway implementation on desktop and VPS without duplicating conversation logic.
- Support multiple explicitly paired hosts with isolated drafts, credentials, cursors and UI caches.
- Match current desktop typography, surfaces, icons, transcript and composer, retaining mobile accessibility.

## Non-Goals

- Rewrite provider adapters, mobile React UI or orchestration in Rust.
- Create a custom VPN, hosted public relay or implicit public exposure.
- Guarantee phone background execution, wake sleeping desktops, or migrate desktop-owned conversations automatically.
- Proxy arbitrary URLs, full desktop RPC, provider callbacks, shell commands or cross-host orchestration through the mobile gateway.
- Treat Tailscale membership as sufficient application authorization.

## Current State

Observed in this checkout; file references identify entry points to inspect during implementation:

| Evidence                                                                                                                                                         | Implication                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/backend/tailscaleRemoteAccess.ts:116` checks daemon/online/Serve proxy target; `:178` enables Serve against the backend port                   | Existing checks are local configuration evidence, not end-to-end phone reachability. Serve currently fronts the backend, not a mobile-only gateway. |
| `apps/desktop/src/main.bootstrap.ts:139` chooses Tailscale URL only when serving, otherwise local URL                                                            | A local fallback may be unsuitable outside the LAN; label reachability explicitly instead of advertising equivalent connectivity.                   |
| `apps/desktop/src/backend/mobileRemoteNetwork.ts:30` scores private LAN IPv4 above CGNAT; default bind is loopback                                               | Inspect wildcard overrides and generated pairing addresses; do not assume Tailscale addresses are selected.                                         |
| `apps/mobile-web/src/lib/mobileSession.ts:1` stores one session; `resolveMobileWebsocketUrl` derives WS from saved backend origin                                | Existing pairing can retain a LAN address. Server exchange response URL is not the sole source used by the client.                                  |
| `apps/server/src/ws/http.mobile.ts:114` derives exchange WS origin from the request URL                                                                          | Test proxy origin handling, but do not assert it causes the observed failure before tracing the client path.                                        |
| `apps/server/src/ws/ws.mobile.ts:38` has a narrow command set and token validation                                                                               | Preserve server-enforced scopes and explicitly enumerate any newly requested task methods.                                                          |
| `apps/mobile-web/src/lib/mobileCommandDelivery.logic.ts:30` preserves pending sends as uncertain after refresh                                                   | Gateway reconnect must not invent fresh command IDs or silently replay mutations.                                                                   |
| `apps/mobile-web/src/lib/mobileConnection.ts:90` handles expiry and browser resume; recovery logic already spans `src/logic/mobileRecovery.*`                    | Extend existing lifecycle, do not replace it with a second retry owner.                                                                             |
| `apps/web/src/components/floating-assistant/FloatingAssistantShell.tsx`, `apps/web/src/components/chat/view/ThreadComposerSurface.tsx`, `apps/web/src/index.css` | Electron hosts these visuals; desktop shell code is not the mobile component source.                                                                |

Recent mobile history includes recovery and runtime changes. This pass inspected source and recent log entries, not their complete implementation evidence. No live network diagnosis or visual browser comparison was performed.

## Phases

Readiness after independent Fable review: phase 1 diagnosis and phase 5 baseline capture can start now; phase 2 begins with Rust gateway prototype work. Phase 3 implementation requires remote phase 7 evidence; phase 6 release requires artifact and lifecycle evidence. Design readiness does not certify these runtime gates. The review used file reads and searches only, with no live network tests.

### Phase 1: Reproduce And Diagnose Off-Network Failure

Dependencies: none. Scope: desktop Tailscale setup, pairing origin, mobile connection diagnostics.

1. Capture redacted evidence from the actual failing route: phone network, selected origin, Tailscale membership/online state, DNS, TLS, HTTP pairing result, WS upgrade, auth result and recovery completion. Never log tokens, pairing secrets or prompt bodies. Inspect only the failing phone session's redacted `backendBaseUrl` first: a saved LAN origin is a candidate explanation because `mobileSession.ts` derives WS from that origin without phone-side tailnet re-resolution. Do not copy the full localStorage session, which contains credentials.
2. Test Wi-Fi then cellular against the same HTTPS tailnet hostname. Confirm phone tailnet access, ACL/grants, host online status and Serve configuration. Distinguish host asleep, unreachable network, TLS failure, expired/revoked session and application catch-up failure.
3. Add host-side doctor output and phone-side staged diagnostics. Include mixed-content and browser private-network access restrictions as candidates, alongside DNS/TLS. A private address alone does not prove the cause. Browser fetch errors cannot reliably distinguish DNS from TLS; say unavailable rather than inventing a cause.
4. Make LAN-only pairing explicit. Re-evaluate Serve after backend port changes and expose stale mappings. Do not silently replace an established host origin with an unverified one.
5. Correct the reproduced defect first using existing TypeScript paths; Rust migration must not delay an independently safe fix.

Likely files: desktop `tailscaleRemoteAccess`, `mobileRemoteNetwork`, bootstrap; server `http.mobile`; mobile pairing/session/connection modules. Exit: captured failing case, regression test and successful off-network retest, or an accurately documented environmental prerequisite.

### Phase 2: Specify And Prototype Shared Rust Gateway

Dependencies: phase 1 evidence; remote plan transport/identity contracts. Proposed new focused crate `crates/bigbud-mobile-gateway`, shared by desktop native deployment and VPS agent deployment. Keep it optional so terminal-only installations do not acquire mobile dependencies.

**Locked architecture decision:** Rust owns the mobile HTTP/WebSocket entry point, mobile asset serving, narrow route forwarding and bounded connection handling. TypeScript retains pairing authorization, provider execution, approvals and conversation storage, including existing command receipts and recovery semantics. Rust forwards requests to the private backend interface; it does not duplicate these state machines or grant authority independently. The same Rust component serves desktop and VPS deployments.

A separate TypeScript mobile-only listener and a Rust-versus-TypeScript comparison prototype are not requirements. The TS listener alternative was considered and rejected in favor of the user's explicit Rust transport preference. Validate the selected Rust design for protocol compatibility, security, resource limits and lifecycle behavior; measurements guide improvements rather than reopening the language decision.

Ownership:

| Component              | Responsibility                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust gateway           | Narrow HTTP/WS routing, bounded streaming, connection health, local authenticated upstream attachment and diagnostics                              |
| Tailscale daemon/Serve | Tailnet reachability and TLS termination; configure explicitly, do not reimplement                                                                 |
| Owning TS backend      | Pairing/session issuance and revocation, authorization on each operation, command receipts, approvals, canonical conversation events and snapshots |
| Mobile React client    | Host selection, drafts, presentation, reconnect and catch-up through existing contracts                                                            |

Use the existing mobile RPC protocol unchanged in the first prototype. Rust must not decode and reimplement orchestration business rules. Expose only mobile static assets, pairing routes, `/mobile-ws` and narrowly reviewed mobile asset routes. Reject `/ws`, full client RPC, provider tool endpoints and arbitrary upstream destinations. Strip untrusted forwarding headers; use a configured external origin and trusted proxy boundary. Upstream endpoints are local, fixed and identity-checked.

Prefer host-served `/mobile/` assets on the same tailnet HTTPS origin. This reduces cross-origin browser dependencies. Keep the hosted mobile site as an explicitly tested compatibility path, not an assumed fix for private-network browser restrictions. No automatic Funnel/public exposure. Preserve other users' Serve routes; mutate only configuration owned by bigbud and support rollback.

Use owner-only local sockets on Unix and restricted pipes on Windows where supported; otherwise authenticated loopback with a startup-generated private credential and no unauthenticated fallback. The browser cannot open SSH or Unix sockets; Serve reaches the gateway, which reaches the local backend. Verify Windows transport support in the prototype rather than assuming Unix behavior transfers.

Start with explicit configurable budgets: 1 MiB inbound WS message, 4 MiB queued bytes per connection, 16 active connections, 10-second upstream connect deadline. Align with existing recovery envelopes before freezing these values; legitimate larger results need pagination, not unbounded buffering. Backpressure or close a slow connection with resumable recovery; never accumulate unbounded output. Rate-limit pairing attempts and authenticate before expensive subscriptions. Retain redaction and immediate backend revocation enforcement on existing sockets.

Exit: desktop and Linux VPS prototypes show protocol parity, rejection of broad routes, bounded memory under slow readers and safe failure when backend stops. Measure incremental archive size/RSS/latency before making footprint claims. Gateway contains no durable command queue or chat database.

### Phase 3: Direct VPS Pairing And Multiple Hosts

Dependencies: gateway proof; remote-agent phase 7 remote TS authority, identity, lifecycle and version handshake.

1. Enable mobile service in the remote composition as an explicit extension to the prerequisite plan. Use that backend's mobile auth and conversation services; no dependency on Electron or a laptop relay. For this narrow mobile surface, direct phone-to-host HTTPS supersedes the prerequisite plan's browser/mobile relay requirement; desktop client transport remains unchanged.
2. Provide an SSH/CLI setup operation that creates a short-lived pairing link for the VPS, with scope and target shown. Enabling mobile access is separate consent from installing the Rust base or provider tools. Existing laptop pairing grants never transfer to a VPS. Invoke pairing issuance over SSH through the remote backend's authenticated owner-only client socket. Do not add pairing to D1's installation-control socket or widen its allowlist. Test that the install socket rejects pairing requests and that unauthorized backend clients cannot issue links.
3. Introduce a versioned host-session collection keyed by the stable host/backend authority identity from the prerequisite plan's handshake descriptor. Backend version and RPC revision are compatibility fields, not identity keys; upgrading must not create a new host entry. Migrate the existing singleton into one entry after identity verification; never merge by display name alone. Backend origin changes require authenticated identity confirmation or re-pairing.
4. Namespace query keys, drafts, pending command IDs, replay cursors and selected threads by authority. Switching hosts cancels old subscriptions; late frames cannot enter the new host's cache. Credentials are never forwarded between authorities or redirects.
5. Reuse remote plan compatibility handshake and refuse incompatible writes with update guidance. Show selected host and connection status beside the conversation.
6. Keep mobile scopes at least as restrictive as today. Inventory desired tasks (send, interrupt, approvals, navigation and existing new-thread flow) against real RPC support before adding allowlisted methods. Unsupported desktop capabilities remain explicitly unavailable.

Exit: phone pairs directly with VPS, laptop is shut down, a turn completes or waits for approval, and a second authorized client observes the same canonical state. Desktop-owned work remains unavailable while its owner sleeps; it is not silently rerouted.

### Phase 4: Reliable Delivery And Recovery Across Network Changes

Dependencies: phase 3 for multi-host coverage; existing-host fixes can ship earlier.

Preserve command IDs and backend receipts across disconnects. An acknowledgement lost after dispatch becomes uncertain; query outcome with the same authority and ID. Never generate a fresh turn on reconnect. Reconcile before allowing an ambiguous resend. The Rust gateway does not retry mutation requests.

Use one client reconnect controller with jittered bounded retries and explicit user retry, plus visibility/online resumption. Clear terminal auth failures until re-pairing; distinguish transport-connected from caught-up. Reuse atomic baseline-plus-event recovery and server epochs. Snapshot/replay gaps trigger bounded refresh, not repeated full-history downloads. Keep drafts through suspension without treating them as submitted work.

Validate revocation, expired sessions, server restart, gateway restart, stale approvals, two simultaneous clients and host switching. A backend death follows the remote plan's interrupted/unknown-outcome semantics; gateway recovery cannot promise live SDK continuation.

Exit: repeated Wi-Fi/cellular transitions, a 30-minute suspension and lost acknowledgements produce one accepted execution per command, no cross-host leakage and an accurate pending/uncertain/interrupted UI.

### Phase 5: Bring Mobile UI To Current Desktop Visual Parity

Dependencies: none for presentation; host controls depend on phase 3. Scope: `apps/mobile-web/src`, shared presentational boundaries only where justified.

Capture current desktop and mobile baselines before implementation. Compare navigation, thread list, title/header, transcript, tool work log, approvals, composer, model selector, loading/empty/error states and light/dark themes. Use current `apps/web` components/tokens as reference rather than copying Electron window controls.

Use a focused new `packages/ui` package (`@bigbud/ui`) for genuinely shared presentational primitives and tokens, with explicit subpath exports and no barrel. Both web applications depend on it; do not introduce mobile-to-web application dependencies or new deep imports from `apps/web`. Move only components needed by both clients, with callbacks/props for behavior and React as a peer dependency. Audit existing cross-app imports and CSS source scanning before migration; remove reliance incrementally as shared pieces move. Package dependency and bundle checks must exclude desktop stores, provider lifecycle, server modules and Electron bridges. Preserve desktop behavior with focused component tests and screenshot comparisons. Preserve shadcn/Base UI patterns, 14px default text, semantic toast colors and full-panel bigbud logo loaders. Implement touch targets, safe areas, keyboard resize, focus order, screen-reader labels and readable narrow layouts. Do not add decorative controls for unavailable capabilities.

Retain drafts, command uncertainty notices, reader position and approval behavior. Introduce a compact host switcher that makes destination unambiguous without dominating the composer.

Exit: reviewed screenshot matrix at 360/390/430px widths, portrait/landscape, keyboard open, both themes and loading/approval/reconnecting states; no horizontal overflow, obscured send controls or regression in draft/recovery tests.

### Phase 6: Package, Roll Out And Document

Dependencies: all relevant proof gates, signed artifact publication and lifecycle from prerequisite plan.

Package mobile assets/gateway as optional compatible components; keep Rust base, gateway and TS runtime version compatibility explicit. Stage updates without interrupting active turns; gateway replacement may reconnect clients but cannot replay commands. Maintain a tested rollback path for gateway configuration/assets without rolling back the conversation database.

Validate desktop hosts on macOS, Windows and Linux, and supported VPS Linux architectures. Publish setup instructions only after tested: phone Tailscale prerequisites, private HTTPS address, pairing scope, VPS direct access, revocation and troubleshooting. Retain old connection path during migration until new clients are verified; never keep an unprotected broad backend exposed as fallback.

## Risks And Decision Gates

- Actual failure cause remains unverified; no claim that Rust fixes networking.
- Tailscale on the phone is a required prerequisite. Setup and connection diagnostics must explain missing or disconnected Tailscale access without claiming that a browser can directly inspect the phone VPN state. There is no public-access fallback.
- Rust adds HTTP/WS dependencies and another lifecycle; prototype must demonstrate shared deployment value and bounded overhead. Reuse protocol semantics rather than duplicating them.
- Hosted-site-to-private-host access can encounter browser policy differences. Test real Safari/Chrome, including installed web apps; prefer same-origin host serving.
- Current browser credentials use localStorage and query tokens. Preserve redaction, audit XSS/token exposure and rotate/revoke credentials; do not expand their lifetime or scope during migration. A future credential transport change needs compatibility tests.
- Remote-plan initial mobile-unavailable policy is intentionally lifted only by phase 3; full desktop RPC remains private.
- Background browser suspension is normal. Server work continues; mobile catches up when resumed. Push notifications are separate scope.

## Testing And Validation

Preserve and extend focused tests: desktop `tailscaleRemoteAccess.test.ts` and `mobileRemoteNetwork.test.ts`; server `server.mobile.http.test.ts`, `server.mobile.ws.test.ts`, `server.mobile.recovery.test.ts`, `ws/ws.mobile.bounded.test.ts`; mobile `mobileSession.test.ts`, `mobileCommandDelivery.test.ts`, `mobileRpc.recovery.test.ts` and recovery lifecycle tests.

Add gateway integration tests for route allowlists, hostile forwarding headers, upstream authentication, revoked sockets, bounded buffers, disconnects and absent backends. Add browser tests for multi-host isolation, screen suspension and visual/accessibility states. Test TLS/Serve and phone cellular paths manually; local mocks cannot certify them. Record host OS, browser/runtime versions, route, timings and sanitized failure stages.

Run explicit-path Oxfmt/Oxlint, affected package typechecks and focused Vitest through `bun run`; Rust fmt/Clippy/tests scoped to the new crate and affected integrations. Never run `bun test`. Full-suite/workspace checks require separate user approval. Every authored source/test file must stay within 400 lines.

Planning validation: documentation formatting and local link checks only. No runtime tests, phone reproduction, builds or benchmarks performed.

## Acceptance Criteria

- Setup explicitly states that Tailscale must be installed, signed in and connected on the phone, with authorized tailnet access to the target host. bigbud pairing remains required.
- A documented cellular test reaches an awake desktop through private HTTPS and distinguishes a sleeping host correctly.
- Phone controls VPS-owned work with the laptop powered off; no hidden laptop relay or shared desktop database dependency.
- Desktop and VPS use the same optional Rust gateway implementation and existing TS command/auth semantics.
- Pairing/revocation/scopes remain enforced; mobile cannot reach full RPC or provider callback surfaces.
- Lost acknowledgements and reconnects never silently create duplicate turns; uncertain outcomes remain visible.
- Two host sessions keep credentials, drafts, receipts, events and UI caches isolated.
- Slow consumers and large histories remain bounded; backend/gateway crashes produce honest recoverable states.
- Mobile visually matches current desktop design with verified touch/keyboard/accessibility behavior.
- Signed packaging, version compatibility, rollback and setup documentation have real platform evidence before release.

## Open Questions

- No product decisions remain open in this plan. The user approved mandatory phone Tailscale access; public access without it is excluded.
- Rust/TypeScript ownership is locked as specified in phase 2.
- Engineering gates: actual off-network root cause, real-browser route behavior, Windows gateway attachment and measured resource budgets. These require implementation/prototype evidence, not user architectural decisions.

## Implementation Handoff Ledger — 13 November 2026

The original mobile coordinator explicitly handed its files to the Astra mobile implementer. The Astra babysitter coordinates remaining work. The original combined checks and review have finished; their recorded results are historical evidence, distinct from the implementer's post-correction reruns below. No validation jobs are currently reserved by this mobile worker.

| Phase | Recorded evidence                                                                                                                                                                                                                                                                                                    | Remaining exit gate                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| P1    | Local diagnostics and phone retest procedure ready                                                                                                                                                                                                                                                                   | Actual cellular reproduction/retest and sleeping-host behavior on the user's phone                                          |
| P2    | macOS/Linux prototype tests, Linux backend integration, synthetic latency and resource measurements recorded in the gateway decision document                                                                                                                                                                        | Windows/native x86_64 execution; desktop lifecycle/Serve integration needs shared-owner agreement; VPS integration needs P7 |
| P3    | Descriptor admission, atomic host collection, per-authority runtime ownership and legacy upgrade pass source review and five synthetic actual-App cases                                                                                                                                                              | Production P7/gateway lifecycle, direct VPS turn with laptop off and second-client acceptance                               |
| P4    | Historical handoff: server 30/100, mobile 45/240 and contracts 15/65 tests; original review returned Partial. Post-correction reruns: four package types, 133 mobile tests plus 17 lifecycle regressions, 14 server tests, five contract tests, recovery/delivery/isolation browser runs and final 40/40 matrix pass | Local review GREEN; physical transitions and 30-minute suspension still required                                            |
| P5    | Shared presentation and incremental accessibility slices GREEN; synthetic matrix passes 180/180                                                                                                                                                                                                                      | Full desktop comparison, approved desktop captures, physical keyboard/screen-reader behavior and P3 host controls           |
| P6    | Separate signed optional metadata/preparation and build producer implemented; extraction and compatibility alignment in progress                                                                                                                                                                                     | Prior gates, signed optional artifacts, compatibility, lifecycle and rollback evidence                                      |

Ownership: the new mobile implementer owns the coordinator's delivery/decision persistence, diagnostics, gateway crate and mobile documentation. c7 explicitly released its bounded snapshots, oversized records, recovery and P1/P2 files through the coordinator; no c7 jobs or edits remain active. Remote workers retain root Cargo files, release workflows, remote runtime and shared package manifest; `bun.lock` was explicitly released by both remote workers for a bounded UI package delta; the bounded UI delta is now applied and the lockfile window returned; no existing package resolutions changed. All inherited and post-correction runs have finished; browser ports 15743, 15745, 15746 and 15747 are released.

Current work is focused P5 presentation extraction and synthetic matrix validation following bounded local P4 FINAL GREEN. Historical review checkpoints below retain their original findings and are superseded by later acceptance entries. Pending desktop screenshot and live-database permissions are not granted by this handoff. No commit, push, deployment, publication, worktree or broad check is authorized.

Matrix follow-up: the new implementer preserved the failed report at `/tmp/p4-baseline-matrix-before-clock.json`, then controlled browser time only for the refused-connection fixture. This retains the real WebSocket failure and retry controller while capturing the required transient state before retries expire. The focused matrix rerun exited 0 with 40 captures and no overflow or page errors (`/tmp/p4-baseline-matrix-clock.log`). Explicit harness formatting, lint, Node syntax and length checks passed (148 lines). The existing independent review remains pending; this synthetic result does not close physical-phone acceptance.

### P4 Independent Review Follow-up

The sole inherited requirements review returned **Partial**, with eight findings. Passing checks did not establish requirement completion. The implementer owns corrections; follow-up review is still required.

| Finding                                                                                     | Correction and current evidence                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 HIGH: 4401 rejection retried and cleared on resume                                        | Shared protocol authorization latch, resume/manual-retry guards and session-scoped reset; focused regression passes                                                                                                                                                         |
| 2 HIGH: non-admitted decision checked a new ID against an old operation                     | Explicit admission result and disabled decision controls while unsettled; approval/answer/interrupt regression cases pass                                                                                                                                                   |
| 3 HIGH: legacy getMobileThread truncates essential payloads and exceeds transport budget    | Clean-file ownership verified and accepted; route reuses budgeted mobile baseline, preserves typed not-found errors; SQL tests cover oversized decisions, streaming, preview notices and encoded <=4 MiB response                                                           |
| 4 MEDIUM: recovery spends retries before transport reconnects, leaving an open socket stuck | Recovery retries pause while transport is closed; first successful open starts recovery without replenishing later storm budgets; both startup gates wait while connecting/retrying. Jitter endpoints test eight attempts over 19.5–39 seconds; late-first-open test passes |
| 5 MEDIUM: route switch seeds new controllers from old draft                                 | Thread component keyed by route ID; same-document browser transition with an uncertain A approval verifies B never checks or persists A's ID and can compose                                                                                                                |
| 6 LOW–MEDIUM: draft first-send acknowledgement precedes created event                       | Refresh retained for draft sends even with current stream; focused acceptance/refresh test passes                                                                                                                                                                           |
| 7 LOW: permanently oversized baseline rebuilt on retry/resume                               | Optional `retryable: false` error metadata for size failures, preserved at client RPC boundary; automatic retry/resume suppressed until explicit refresh; regression passes                                                                                                 |
| 8 LOW: answers settled through check/resend leave stale draft                               | Shared accepted-decision cleanup; check/resend assertions verify only that request's answers are removed                                                                                                                                                                    |

The matrix clock change is valid synthetic capture evidence, but did not prove retry-state duration. The final inherited review found that the original failure was recovery exhausting its budget early, not transport exhausting retries. Finding 4 corrects this distinction. Physical Wi-Fi/cellular switching and 30-minute suspension remain open.

Post-correction evidence so far: configured server, mobile-web and contracts typechecks exit 0; mobile focused regression run passes 26 files/133 tests. First legacy SQL run passes 2 files/6 tests. Focused format/lint and direct length checks cover 29 source/test files (largest 399 lines). Final focused server tests pass 5 files/14 tests; contracts mobile recovery passes 1 file/5 tests. Web typecheck also exits 0. Recovery, delivery and same-document thread-isolation browser runs pass. The first post-correction matrix exposed a further ordering bug: a late socket close overwrote an already scheduled retry. Preserving retrying on non-terminal close fixes it; 17 focused lifecycle/auth/retry tests and the repeated mobile typecheck pass. The final matrix captures 40/40 without overflow/errors (`/tmp/p4-astra-matrix-final.log`). The same reviewer must reconcile these corrections; no new reviewer fleet was created. No P5 dependency edits, commit, push, deployment or publication occurred.

The original coordinator has been asked to resume the same independent reviewer for the eight corrections and the close/retry ordering follow-up. Local code checks are green for this patch; plan acceptance remains pending that review and the recorded physical/environmental gates.

Follow-up review routing is blocked: at 19:09:32Z the original coordinator reported its provider's five-hour usage limit (reset shown as 22:10 Europe/Brussels). Sending the review request did not establish that a review started. The babysitter has been notified to route one independent follow-up through an available harness or review it directly, preserving the original eight-finding baseline. P5 remains paused pending local P4 requirements signoff.

### Sole Follow-up Review: Lifecycle Corrections

The babysitter routed one replacement read-only reviewer after the original provider limit. That review returned **Partial**: decision admission, legacy bounds/preservation, thread isolation, draft-refresh source and answer cleanup were met. Three lifecycle issues remained and are now patched, awaiting the same reviewer's next pass:

1. Revocation during an already scheduled backoff could still acquire a socket. Actual socket acquisition now checks the shared authorization latch; a scheduled-backoff → 4401 → timer regression verifies no second native WebSocket and no exhaustion overriding authorization.
2. The socket attempt counter reset on open, unlike the Effect retry schedule. Exhaustion now comes from actual schedule termination; a successful first open followed by failed reconnects reaches exhausted and leaves the loading gate.
3. Permanent baseline rejection lived in a replaceable controller. It now belongs to session/scope state retained by the orchestration hook. Automatic replacement preserves it; explicit Retry, explicit refresh or a changed scope/session may clear it. Both controller replacement and actual app provider/hook browser regressions cover exhaustion → focus resume → explicit Retry.

New focused results: mobile typecheck exits 0; 22 recovery/connection test files pass 101 tests. The actual-hook rejection/resume and existing recovery browser harnesses pass. The new isolation and rejection/resume harness commands are registered in `apps/mobile-web/package.json`, mirrored in `justfile`, and listed in `docs/COMMANDS.md`; no dependencies or lockfile changed. External acceptance and P5 remain excluded from this local correction signoff.

### Selected-thread and Late-close Follow-up

The same reviewer confirmed the scheduled-backoff authorization acquisition fix, but withheld local signoff for two remaining event-order/cleanup issues. Both are now patched:

- A nonterminal close after actual retry exhaustion preserves `exhausted` and the escalated incident. Terminal authorization still takes precedence. The regression runs error → schedule exhaustion → delayed close, rather than closing before exhaustion.
- Selected-thread effect cleanup no longer calls `refresh(null)` during client replacement. True route deselection changes scope explicitly from the app frame; disposed `refresh` cannot mutate shared rejection. A replacement controller restores the selected scope in its initial state. The actual-app rejection/resume browser regression now starts on a selected thread and checks automatic replacement, explicit Retry, and true route deselection/reselection.

Focused lifecycle/recovery tests pass 22 files/102 tests, and the configured mobile typecheck exits 0. The selected-thread rejection/resume browser regression passes automatic replacement, explicit Retry and genuine route deselection/reselection with no page errors; its home snapshot fixture was corrected to include proposedPlans before accepting that result. Existing isolation and recovery browser harnesses also pass. Explicit formatting/lint and length checks cover the nine changed source/test files (largest 396 lines). These are local synthetic checks; the same reviewer must confirm the two corrections before local signoff. No server, contract schema, dependencies or lockfile changes were needed in this follow-up.

### Bounded Local P4 Acceptance and P5 Start

The same reviewer returned FINAL GREEN on the two remaining lifecycle findings; prior MET findings stand. This is bounded local P4 code signoff based on source inspection and worker-reported checks, not physical/network/platform or whole-plan acceptance. No further duplicate P4 review is required absent meaningful changes. Phone cellular/30-minute suspension, Windows/native x86_64, remote P7/P3 runtime, approved desktop screenshots and live-database measurements remain open.

P5 begins with an unchanged-presentation extraction of shared alerts, status surfaces, notification typography, composer surface tokens and a presentation-only class helper into explicit @bigbud/ui subpaths. Both apps consume the package; desktop compatibility exports preserve callers, mobile imports remove these deep application dependencies. CSS source scanning includes the package; remaining legacy cross-app imports are retained for incremental migration. Validate focused presentation tests, package/client types, mobile build dependency boundaries and existing synthetic mobile matrix. Desktop captures remain unapproved.

### P5 Shared Presentation Evidence

The first shared package slice is implemented: alerts, status colors, notification typography and composer surface tokens match the committed desktop implementations byte-for-byte except the local class-helper import. Both apps use @bigbud/ui; desktop compatibility exports preserve existing paths. Five mobile deep application imports are replaced with package subpaths, and both clients reuse the shared cn helper. Other mobile cross-app imports remain documented incremental migration debt. CSS scanning now includes shared sources; the mobile fallback web source path is corrected.

Validation: UI package typecheck and six presentation tests pass; mobile typecheck and four focused presentation/delivery files (28 tests) pass; desktop web typecheck and two helper/status files (10 tests) pass. The production mobile build succeeds, with an inspected shared-package transitive module graph containing no application/server/Electron imports (1,693 modules inspected). The existing large-chunk build warning remains; no bundle-size improvement is claimed. Filtered frozen-lockfile install passes; the lock delta is 23 insertions only, and every prior package resolution is unchanged. Formatting/lint cover explicit paths; edited source/CSS files are at most 400 lines. New package commands are registered in docs/COMMANDS.md and justfile; focused document links/format and just formatting pass.

The original post-extraction matrix passes 40/40. Expansion adds long approvals, all widths in landscape and reduced-height keyboard simulation, and Send/Approve viewport checks. The first expanded run was stopped after finding a harness assumption that an approval panel still contains a textarea; only ordinary-thread keyboard cases now focus it. The final expanded matrix passes 90/90 with no overflow, page errors or out-of-viewport Send/Approve controls (`/tmp/p5-mobile-matrix-expanded-final.log`). Delivery and recovery browser regressions also pass on the extracted components. The existing reviewer returned FINAL GREEN for this bounded shared-presentation slice with no findings; checks were inspected as worker-reported evidence, not rerun by the reviewer. Desktop baseline capture permission, real keyboard behavior, full desktop/mobile state comparison, and P3-dependent host switcher remain open. No live database or desktop screenshot was accessed, and nothing was staged, committed, pushed or published.

### P5 Additional Synthetic State and Accessibility Work

Following bounded extraction signoff, extend the fixture matrix with loading, empty thread, questions, work log and model-picker states. Audit keyboard activation and focus using fixture-only browser routes. Initial source audit found the composer relied on placeholder text rather than a persistent accessible name, and the work-log disclosure lacked expanded state and a touch-sized target. These local accessibility corrections do not change command delivery. Physical keyboard and screen-reader acceptance remain open.

The first extra-state fixture used a question tone unsupported by the real RPC codec; it was corrected to `info`. A unit fixture also needed its item type preserved as a literal. The corrected question/work-log/model-menu run passes 54/54 with no overflow/page errors. Mobile configured typecheck and five focused files/25 tests pass. Source/test formatting/lint and length checks pass (largest MobileComposer.tsx at 400 lines). The final full 180-capture matrix completed with zero overflow or page errors (`/tmp/p5-complete-synthetic-matrix.log`, `/tmp/bigbud-mobile-baseline/results.json`). It includes loading/empty states, keyboard question selection, work-log Enter toggling and 44px target assertions, and model-menu Escape focus return. The completed result was retrieved after session resumption; no matrix rerun was needed. Incremental accessibility review is requested through resumed coordinator `9c0371f2-b16d-44a0-9e52-0f6892f9f1ca`; delivery alone does not establish reviewer availability or a scheduled review. P4 local and P5 shared-extraction acceptance stand. Physical phone/network, physical keyboard/screen reader, desktop-capture/live-DB permissions, Windows/native x86_64 and P3 remote P7 prerequisites remain separate open gates.

### Bounded Incremental Accessibility Acceptance

The resumed coordinator's sole read-only reviewer `/root/mobile_accessibility_review` returned GREEN with no actionable findings. It inspected composer accessible names (including answer mode), work-log linkage/expanded state/native keyboard behavior/touch target, the unit tests, five added fixture states and stored 180/180 matrix and 5-file/25-test results. It did not rerun checks. The mobile typecheck log has no diagnostics; exit 0 remains implementer-reported evidence. P4 and shared-package acceptance were not reopened. This closes only the incremental synthetic accessibility slice, not whole P5 or physical assistive-technology acceptance.

Next acceptance prerequisites, consolidated:

- **Phone access:** run the linked phone retest procedure with an authorized, connected Tailscale phone and an awake test desktop using this checkout's mobile build. Record Wi-Fi/cellular transitions, sleeping-host recovery, revocation, single command delivery and 30-minute suspension. No deployment is implied.
- **Desktop capture permission:** approve capture of a designated non-sensitive desktop test session for current light/dark baseline comparison. Existing fixture-only mobile screenshots do not establish desktop parity.
- **Physical input/accessibility access:** real on-screen keyboard resizing, external keyboard navigation and screen-reader checks on a specified phone/browser. Reduced viewport simulations do not certify these.
- **Live-data permission:** approve a narrowly scoped read-only size/performance measurement against the designated live database before any such access. Synthetic bounds are already tested; no prompt bodies or credentials are needed in the report.
- **Platform hosts:** an authorized Windows test host and native x86_64 host for gateway execution/attachment and lifecycle evidence. Emulated amd64 results do not replace native acceptance.
- **Remote dependency:** remote P7 runtime/authority/key lifecycle and handshake endpoint readiness must be handed over before P3 integration, direct VPS pairing, host-switcher isolation and laptop-off acceptance. Schema-only readiness is insufficient.
- **Release:** signed artifacts, compatibility/rollback and prior acceptance gates remain prerequisites for P6; commit/push/deployment/publication still require explicit authorization.

No remaining reviewed local defect is asserted. Further P3-dependent integration awaits the remote readiness handoff; further actual desktop/phone/live-data acceptance awaits the access above. Existing synthetic evidence remains available for review without rerunning checks. Mobile holds no shared-check or dependency reservation; remote's latest server typecheck reservation remains respected.

### 14 November: Reader-position Correction and Remaining Preparation

Full phase reconciliation identified existing P5 geometry/drawer harnesses whose coverage was absent from the latest extraction evidence. The drawer run passes focus restoration, rapid close/reopen, reduced-motion closure, scroll-lock cleanup and forgetting during exit without retained sensitive content or page errors (`/tmp/mobile-p5-drawer-final.log`).

The geometry run exposed a genuine startup race: after moving away from latest, the 96ms settle timer moved the transcript from scrollTop 0 to 7850. `MobileThread.scroll.ts` now checks the existing following state before that delayed scroll. The geometry fixture controls page time while loading in 10ms increments, then advances past the timer after moving away from latest and appending content. The strengthened test fails with the guard removed (`/tmp/mobile-p5-geometry-clock-red.log`) and passes with it (`/tmp/mobile-p5-geometry-clock.log`), also covering Latest, empty centering and approval reachability. The guard is restored in the current source. Mobile configured types exit 0 and two focused following tests pass. The same incremental reviewer subsequently accepted this correction as bounded GREEN; earlier accepted P4, shared extraction and accessibility slices remain accepted.

The [phone qualification worksheet](../validation/2026-11-13-mobile-phone-retest.md#remaining-qualification-worksheet) now specifies native platform, Serve/lifecycle, direct-authority, host-isolation, desktop comparison, physical input, screen-reader, live-size and release/rollback procedures with required setup and evidence. Preparation is not execution or permission. P1/P2 physical/platform gates, P3 runtime handoff, remaining P4/P5 physical acceptance and P6 release gates stay open. Remote readiness was requested from canonical thread866; no runtime readiness is inferred from its schema. No server check, dependency change, heavy build, snapshot or cleanup was performed by mobile.

Final repeat after formatting could not launch Chromium: the existing Playwright headless-shell binary was no longer present (`/tmp/mobile-p5-geometry-final-green.log`). This is an environment failure, not a passing rerun. The prior controlled-clock green run and guard-removal red run remain recorded; the restored source matches the green implementation. No browser download was started because shared disk cleanup/build capacity is coordinated. Incremental review should consider this exact evidence boundary.

### Startup-scroll Bounded Review Acceptance

The same reviewer `/root/mobile_accessibility_review` returned GREEN with no actionable findings for the two-file startup-scroll correction. It inspected the current following-state guard, retained interaction/connected guards and timer cleanup, and the controlled-clock regression. Stored RED shows 0 → 7850 without the guard; stored GREEN preserves reader position and verifies Latest. The final missing-executable launch failure contributes no behavioral evidence. Source equivalence is implementer-reported and supported by the one-line production diff; historical logs do not contain independently recorded source hashes. No repeat/download is required solely for this scoped signoff.

Remote P7 ARM64 exploratory packaging is running according to the coordinator; it is neither production authority/lifecycle readiness nor native x86_64 acceptance. P3 remains gated on the runtime handoff. Local P4 correctness, P5 shared presentation, incremental accessibility and startup-scroll corrections are accepted. Remaining P5 desktop comparison, actual phone keyboard/screen-reader acceptance and P3 host controls are not complete. The qualification worksheet is ready for authorized execution; no physical/platform/live-data or release gate is waived.

Browser availability follow-up: SSH validation helper `83ae6d42` confirmed that its user-approved cache cleanup removed `~/Library/Caches/ms-playwright` (528 MB), including `chromium_headless_shell-1217`. This explains the final prelaunch failure; the earlier RED/GREEN logs are unaffected. No reinstall or repeated check is needed solely for the accepted scroll signoff. Before future browser-dependent work, restore the version required by the workspace's Playwright installation through its documented setup command and coordinate shared jobs. The helper reports no further cleanup planned.

### Full-plan Completion Contract

The user now requires minimum two independent full-plan review → original implementer fix cycles before handover, with the coordinator creating one standalone review thread for mobile and one for remote and reusing those reviewers. Existing slice signoffs remain valid but do not count as these full-plan cycles. No new implementation agent is assigned. The [exhaustive mobile requirement/exit-gate ledger](../validation/2026-11-14-mobile-full-plan-ledger.md) separates local completion, remaining engineering, user/device acceptance and release gates. Current overall verdict is Partial; neither cycle is claimed complete and no entire-implementable-scope ready signal is issued. Production P7 readiness must trigger P2/P3 implementation, not a premature testing-only handoff.
