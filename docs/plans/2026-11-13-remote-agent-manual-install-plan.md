# Remote agent installation, persistence and orchestration

> **Status: Partially implemented** (28 November 2026). Phases 1–8 are implemented and committed, and `dev` and `main` were pushed on 19 November 2026; SSH control of the agent now runs through the Rust SSH owner (`a763e31ab3`, `dd28a7c876`). Remaining: the gates that need real infrastructure, credentials or hardware (x86_64 runs, physical laptops and phones), listed in the [completion status](../reports/2026-11-18-remote-mobile-completion-status.md). Windows client items are deferred because the remote backend was dropped on Windows clients on 27 November 2026.

**Date:** 13 November, 2026 (decisions recorded the same day)
**Owner:** Unassigned

## Current completion checkpoint — 15 November 2026

**Latest 16 November validation:** the configured live 219-path server checkpoint passes with
unchanged tracked inputs. The production `backend setup/status/enable/disable-boot` CLI has bounded
independent review and focused checks. Actual CLI9/10 setup and explicit enable now succeed in fresh
isolated Linux accounts. The first setup exposed missing generation-directory provisioning; its
strict-verifier-preserving correction passes 26 focused tests and the partial failed account remains
untouched. Real HTTP authentication passes; actual WebSocket testing then exposed an inner query-only
check that rejected the private relay's Bearer header. That correction has bounded peer acceptance,
23 focused authorization/relay tests and actual corrected-runtime public RPC/PTY evidence.

Frozen Node10's actual account-service terminal survives graceful backend shutdown and SIGKILL with
the same shell PID/start and Rust supervisor PID/start/cgroup. Fresh public subscription output works
after both outages, new client generations fence stale Close requests, and explicit Stop reaps the
shell and stops background work. The initial driver incorrectly required an unchanged client
generation; that failed assertion is preserved and corrected to test the intended fresh generation.
Packet: `/tmp/bigbud-p7-service-vm-fixture-20261116/vm-pty-cli10-r4.log`.
Real PAM logout and reboot qualification remain in progress; no production VPS or release is implied.

Cold frozen-source typing is recorded separately: restored public test fixtures resolve the missing
input errors, but 32 existing declaration portability diagnostics remain across 17 files. That check
is exit2, not a pass. Older validation source archives also contained two ignored runtime-state
members; their payloads were not inspected during the audit. Those archives are now owner-private,
and the clean Node10 source projection omits both members. Only emitted program files were staged
in the VM. The later live check includes the final WebSocket correction, native protocol codec
slice and pure mobile worker; all 219 held paths and all 5,505 configured program inputs remain
unchanged. Native bridge execution and mobile activation still need separate qualification.

The unadvertised native service-lease core builds with the existing installed compiler. Four
actual offline Linux ARM64 process tests pass for original-child detach, dead-controller-only
resume, stale-grant fencing, late-fork cleanup and uncertain-exit capacity retention. The first
harness run correctly refused a PID1 controller; an explicit parent fixes only that harness.
The core is not yet connected to the authenticated account protocol or mobile activation.

**16 November continuation:** optional-mobile source and private transport composition are accepted
in bounded scope. Frozen source23 manifest
`798cc253d7afc0302508b0f5026f6cb57b19fcf12d79dbbb16cc8e3766eb2c99` has configured
contracts/server types and focused tests passing. Actual Linux ten-test packet:
`/tmp/bigbud-p7-mobile-socket-20261115/FINAL-HANDOFF.md`, evidence manifest
`b73d160e9d8fa4585f6fc43bc053686936a06b65d607b98846f142e684b99a13`.
Separate owner/mobile sockets and the shared client/mobile HTTP bootstrap lock pass. Access stays
default-off; descriptor readiness requires real consent and a verified gateway lifecycle producer,
which remains unfinished. Gateway query-free descriptor forwarding/cancellation ownership has
separate native macOS source/check acceptance; it does not activate phone access.

The native client owner/cursor foundation also has independent source acceptance:
`/tmp/bigbud-p7-client-context-20261115/REMOTE-REVIEW.md`, five-file manifest
`7b76513bd863fb469049d33a74084c81db2ef1a727f0e7d140335c25d9e0e876`.
Eighteen focused tests, configured web types and explicit static checks pass. Separate owners
isolate delivery subscriptions, applied cursors and late acknowledgements; the existing local
singleton remains compatible. Authenticated relay transport and bounded caller-owned leases now
have source acceptance, including confirmed-child cleanup and final-response preservation.
Its production approved profile remains setup-required. Renderer caches/assets, selected-backend UI
and full multi-client recovery remain later engineering. Account-service activation remains
fenced pending strict account-reservation review, complete executable-graph provenance and
actual service lifecycle qualification. A later repeated native test reproduced a parent-death
late-write failure despite the earlier armed-gate passes. Its replacement monitor uses a separate
session, an owned command group and unreaped leader identity. Five host real-process tests,
including twelve backend/caller-group death cycles, now pass. Root review identified bounded-read, observation-error cleanup and empty kernel-view gaps;
those corrections and the finite-preflight enable bridge now have bounded source acceptance.
A further private-Node PATH correction passes 44 service tests and preserves the independent
Rust role; child Node lookup also passes in the isolated VM. Its scoped Linux x64 compilation
check passes; Linux ARM64 native build and actual account-service activation remain unaccepted. Earlier passes remain
historical evidence and do not close production lifecycle qualification.

Finite account-service entry now has twenty-five focused passing tests, configured server types
and explicit static checks. It consumes the internal marker before heavy imports, reconciles
under the real state-directory lock, settles cancellation before persistence cleanup, and checks
the actual authority/installation against private service configuration. Independent review found
provider subprocesses could inherit the service token; the correction removes service credentials
from the environment and passes the resolved configuration directly to the server. Packet:
`/tmp/bigbud-p7-service-preflight-20261116/SOURCE9-HANDOFF.md`. Missing claimed identities now
refuse without generating replacement keys; expected pins are validated before SQLite opens.
Main startup also requires the same existing identity after reacquiring its lock. Source9 has
independent bounded acceptance and configured server types passing; actual activation remains pending. A fresh isolated OrbStack Linux VM is prepared using the existing installed tool;
no host service or linger setting was changed. A subsequent two-path entry increment adds a fixed
capability probe and finite-preflight-only mode using the same canonical bridge, before server
import. Eleven focused entry tests, configured server types, offline Linux build and packaged
capability/help/refusal probes pass. The complete new Node graph also verifies/revalidates inside
the isolated Linux VM with an ephemeral fixture signer; no production signing or service activation
is implied. Packet: `/tmp/bigbud-p7-service-preflight-20261116/BIN-FINITE-HANDOFF.md`.
Production backend provenance remains open.

A later frozen Node union includes owner-mobile CLI, authenticated relay/leases, component
publication and gateway identity probe. Its build, compiled capability/help/refusal and
`mobile pair --help` checks pass with an empty temporary home; all 5,729 source hashes remain
unchanged. Packet: `/tmp/bigbud-p7-node-union-20261116/final4/BUILD-HANDOFF.md`.
The new graph signing producer passes 47 focused tests and configured scripts types for its
supported static subset. It explicitly refuses the full backend's dynamic/native loaders;
complete provider/native staging remains unfinished. Native27 now verifies all receipt-bound runtime files before loading Node, including imported chunks, with 49 scoped service tests and scoped Clippy passing. Independent review found an older-native capability admission gap; its correction and original-proof receipt serialization remain required before service qualification. The frozen27 Linux ARM64 release crossbuild and offline capability probe pass using already-installed Rust/compiler sources and cached Linux libraries, without a compiler installation. This custom build-std fixture is not official release-toolchain certification. Evidence: `/tmp/bigbud-existing-rust-linux-20261116/native27-provenance.json`.
Neither source signing nor CLI help closes real account-service or production release gates.

A further native R3 checkpoint closes selected-launcher capability and exact-directory parity:
50 scoped service tests/Clippy pass, and the frozen ARM64 executable builds and runs in offline
Linux using installed Rust1.95 sources/compiler and cached Linux libraries. No compiler image was
downloaded. The custom build-std artifact is fixture evidence, not shipping-toolchain certification.
An original-token-only receipt serializer now supplies the full native graph projection. Actual
isolated UID501 setup exits0 through real backend lock/identity/SQLite, signed staging, private receipt,
unit staging and canonical Rust admission. Backend enablement safely refuses an emitted SQLite
worker-entry import bug. A focused full-bundle regression reproduces it; strict entry signatures
fix it and preserve actual worker startup/close. Frozen Node union7 builds, passes entry probes and
retains all5,793 source hashes. Fresh UID502 account/user-manager preparation allows the production
setup API's next proof without overwriting the prior namespace. Backend outage/logout/reboot and
complete production distribution/profile/provider gates remain open. Optional mobile direct-child
proof is not independent account-service gateway ownership; that native lease handoff is required
before production mobile activation.

**Latest bounded milestone:** real local Rust PTY integration now passes. The signed managed
supervisor retains the same shell PID/start, supervisor PID/start/epoch, owner intent/resource,
runtime digest and pins through graceful backend shutdown and SIGKILL/restart. Fresh input
returns distinct live public-subscription output after both outages. Explicit Stop releases the
workspace lease and runtime pin. Recovered snapshot history remains truthfully unavailable.

Packet: `/tmp/bigbud-p7-local-pty-20261115/FINAL-HANDOFF.md`, sixteen-file evidence manifest
`0881bd2ee5e26ac568e2edb3f7454252f5fa96839b79442423421ff04ba68ebb`.
Actual driver exit 0, 29.756 seconds; owned-container cleanup exit 0 and container stopped.
This qualifies Linux ARM64 Docker sibling-process lifetime only. Production account service,
logout/cgroup/reboot, providers, updates and optional mobile gateway remain open. The first
snapshot-history driver failure and original outer metadata volume-label error are preserved
with explicit corrections; neither contributes a false pass. Both plans continue in parallel.

This checkpoint supersedes historical pending recovery entries below only for the stated
artifacts and scenarios. The full plan is not complete. The Phase 7 and Phase 8 rows were updated
on 18 November 2026; see the [completion status](../reports/2026-11-18-remote-mobile-completion-status.md).

**Decision (27 November 2026):** the remote backend is dropped on Windows clients. A Windows
desktop app does not set up, open or relay a remote backend on a Linux server; the server and
desktop shell refuse with "The remote backend isn't available on Windows yet." Windows remote
hosts remain a non-goal. Windows client rows (P4 launcher/CLI acceptance on Windows, P6 Windows
clients) are deferred, not failed; x86_64 items stay open. The Windows SSH owner, native helpers,
D1 local-control pipe and CLI launcher code stay in place for the local Windows app and SSH
workspaces.

| Scope      | Current disposition                                                                                                                                               | Remaining work                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phases 1–5 | Installation, diagnostics, trusted inbox adoption, CLI/capability and launcher engineering largely implemented                                                    | Shipping-artifact/release delivery and actual-provider qualification remain separate. Native Windows: Deferred: Windows clients dropped for the remote backend (decision 2026-11-27)                                             |
| Phase 6    | Warm attachment and input recovery accepted in the recorded live scenarios; same-boot and real prior-boot managed restart now pass with the epoch-mode correction | Bounded Linux ARM64 development-client lifecycle proof now passes; native x64 and packaged qualification remain separate. Native Windows clients: Deferred: Windows clients dropped for the remote backend (decision 2026-11-27) |
| Phase 7    | Implemented and committed on `dev` (18 November 2026); M1–M3 live on arm64 Lima ([completion plan](2026-11-17-remote-completion-plan.md))                         | Provider conformance with real credentials, real VPS and x86_64, packaged-app runs, live re-run of the test-only fixes                                                                                                           |
| Phase 8    | Implemented and committed (`25f359aebc`, `e312c2fa1f`, `a216835c89`, `d220098854`, `f49e521f6e`); M6 live re-run passes on arm64 Lima                             | Peer hosts UI live, approval waits on the worker, grant expiry, two physical laptops, x86_64                                                                                                                                     |

Fresh bounded recovery evidence uses the isolated corr2 plus epoch-mode correction snapshot at
`/tmp/bigbud-remote-resume-20261115/src`. Its server bundle SHA-256 is
`9aa62c10080cf08a1a63f3ff2f4142736351e88ca7d19449cfe042a7e841dd82`;
agent `0bde98f8` and signed fixture source remain unchanged. No new production source fix was
needed during this continuation; the previously reviewed correction accepts only owner-private
0600/0700 epoch files.

- **Same-boot reproduction:** fresh target `h1resume2`, port 33121. A supervisor crash followed
  by failed CLI install retires only the exact rejected admission. Managed restart reaches a
  verified new epoch in about 4.2 seconds. Repeat request is idempotent; old terminal pins and an
  unrelated control process remain; old attachment creates no process; a fresh terminal echoes.
- **Real prior-boot recovery:** disposable Ubuntu 24.04 ARM64 VM on port 33111, power-cycled with
  distinct kernel boot IDs and no `launch.exit`. Recovery after local backend restart reaches a
  verified new epoch, preserves old pins, refuses old terminal revival and accepts fresh input.
  The first post-reboot attempt had no running local backend (CLI exit 6 / WS connection failure)
  and contributes no acceptance. The successful resumed scenario and explicit assertions are
  retained under `live/scen-priorvm/s/` with `ACCEPTANCE.json`.
- **Container limitation retained:** `h2resume` preserves unresolved admissions when a container
  restart leaves the kernel boot ID unchanged and supplies no death receipt. This is conservative
  refusal, not evidence for a real reboot.
- The first same-boot continuation was interrupted by an app restart and is distinct from the
  uninterrupted reproduction. Historical failed packets, preserved-host incidents and original
  source/check evidence remain unchanged. New backend SSH audit allows only its scenario port.
- Lima 2.3.0, the disposable VM, private Lima home and downloaded VM image cache were removed
  after the test as requested. A fresh shell confirms `limactl` and the formula are absent.

Linux client qualification was prepared in a new isolated Docker client. An initial
execution copy contained the inherited snapshot's signing-related dotenv configuration, and Bun
reported loading it during dependency installation. Preparation was stopped before desktop/web
builds or app/backend launch. The original client PID namespace and its execution volume were
removed, then recreated from archives with an explicit source whitelist and credential/local-state
exclusions. The reviewer independently checked sanitized archive membership and accepted the new
preinstall audit in its stated scope. Original registry/download exposure remains unverified;
the initial plain install log was overwritten and the dotenv observation remains in the tool
transcript. Clean future preparation does not retroactively clear that incident or count as a
Linux lifecycle pass. Distinct subsequent logs and stopped-run exits are retained.

**Linux client lifecycle milestone accepted:** the final outer Docker command completed with
actual exit 0 (session 93819). The immutable evidence packet is
`/tmp/bigbud-p6-linux-client-20261115/FINAL-HANDOFF.md`, fourteen-file manifest SHA-256
`208190291fbea87cacc25c176b3b502603403a58e88fdd433d2dd3e1093d491f`.

- Actual Electron Quit ended both the app and its backend in 69ms without a signal fallback.
  Remote output advanced while both were down. Relaunch recovered the same PTY process/start
  identity, resource, epoch and pin, then accepted fresh input; the second actual Quit completed.
- The initial driver used a lockfile/main-window observation as readiness. The successful driver
  waits for actual desktop `ready` state plus fresh HTTP 200 before opening its dedicated,
  authenticated public-RPC WebSocket. Earlier Node/browser handshake failures are retained.
- The Docker client had PID 1 `sleep`, leaving the first exited backend as a zombie. The unchanged
  safety fence correctly refused takeover. The passing fixture uses an unprivileged Python
  subreaper for new descendants and a fresh SSH target, preserving the failed target and rows.
  The prior backend's `/proc` entry is absent before the new input claim; no live-work or
  ownership guard was weakened.
- SSH audit records 93 allowed invocations, all to the new target port 33131. Two known blocked
  inspection attempts are retained; agent-detection inspection is not qualified by this test.
- Scope is ARM64 Linux, development/unpackaged Electron. Chromium's sandbox required a
  fixture-only fallback after Docker namespace EPERM. The Linux signed workspace-agent override
  was supplied; unavailable automatic organisation was visible. The reused macOS-built JS bundle's
  build environment was not captured, so this is not a reproducible Linux runtime-closure claim.
  Initial dotenv/overwritten-log qualifications above remain. Windows, native x64, signed packaging,
  native menus, provider conformance and publication are not implied.

This clears the applicable Linux client prerequisite for continued production-backend engineering.
**Phase-7 authenticated core milestone accepted:** the independently executed Linux ARM64
profile passes against frozen 37-file manifest
`030347cf7affbedea624e05a2b82460067f4ea31c12939c784ff6722a948d297`.
The runtime packet is `/tmp/bigbud-p7-profile-20261115/FINAL-HANDOFF.md`, 26-file manifest
`b0fa2d55fc2a8d61d682355ea27d9f4f77508a9347c0d2e4f40de3e8f46f55f9`.

- Actual authenticated owner-socket RPC succeeds; absent/wrong credentials and unsupported
  revisions fail. The loopback callback listener rejects client routes and WebSocket upgrades;
  the owner socket rejects callback routes. A discovered shared-router leak was corrected and
  failed attempts remain recorded.
- Graceful shutdown removes the socket and process; SIGKILL followed by restart recovers the
  stale socket. Both restarts retain the private authority. Copying the state root fails closed
  without regenerating identity. Graceful interrupt exit is 130, not zero.
- The sanitized, network-isolated Linux build used existing dependencies and a fixture-only
  synthetic machine ID because the container image lacks one. No host ID was copied. All
  selected providers and mobile access were disabled; native organisation was unavailable.
- This accepts the core composition only. Durable local Rust terminals are being integrated
  separately. Independent launch/adoption, provider conformance, updates, client authority
  switching, release packaging and production mobile composition remain unfinished. The private
  client handshake is not a public mobile readiness endpoint.

The current orchestrator coordinates a remote implementation lead, an independent mobile UI lead,
a dedicated Linux validation agent and bounded milestone reviews. Remote owns shared backend/startup seams; mobile does not edit
those paths. Conflicting mobile work waits for completed remote work and an explicit interface
handoff. The latest user direction explicitly requires both implementations to continue in parallel:
the remote lead may implement phase-7 foundation source while the separate validation agent resolves
the Linux execution blocker. This supersedes historical source-mutation sequencing restrictions
below. It does not waive validation before production activation or invent a mobile runtime handoff.
No full-suite checks, commit, push or publication is implied.

## Summary

Let a user, or an agent acting for them, install or replace the bigbud remote agent without
depending on the in-app consent dialog succeeding. Three routes are planned, sharing one
server-side install transaction:

1. **Remote-side manual placement.** The user downloads the agent on the remote machine with a
   published script. bigbud then registers and activates those bytes without uploading anything.
2. **Local CLI.** `bigbud remote-agent install <target> [--replace]` runs the existing install
   transaction through the running backend.
3. **Agent tool.** The same operation is exposed as a bigbud capability so agents can request it.

A static Linux build and honest error reporting are included because they remove the most likely
reasons the automatic install fails today.

Subsequent phases harden persistent terminals, add a remote-owned TypeScript backend using
shared bigbud services, and then add remote orchestration. They do not block independent delivery
of the installation phases. No implementation or provider compatibility is implied by this roadmap.

## Related Work

- Bigbud note or Kanban card: None identified. This plan came from a chat investigation on
  13 November, 2026.
- Prior remote agent investigation: [remote-agent-0.2.205-upgrade.md](./remote-agent-0.2.205-upgrade.md).
- Reference design: herdr-core machines documentation,
  <https://github.com/herdrdev/herdr-core/blob/master/docs/machines.md>.

## Problem

The automatic install often fails, and the user cannot tell why or work around it.

Observed facts:

- The published release is healthy. `remote-agent-install-source.json` for v0.3.3 downloads,
  parses and verifies its signature with the current shared artifact module. Both Linux binaries
  are present.
- The published x86_64 agent is dynamically linked and requires `GLIBC_2.34`. It cannot run on
  Ubuntu 20.04, Debian 11, RHEL/Rocky/Alma 8, Amazon Linux 2 or Alpine. The release job builds
  glibc targets on `ubuntu-22.04` (`.github/workflows/release.yml:144-147`).
- The install uploads the whole binary as base64 through one SSH command with a 60 second limit
  and truncated output (`apps/server/src/remote-agent/remoteAgentInstall.ts:174`, `:231-233`).
- The install script needs GNU `stat -c`, `sha256sum`, `flock`, `readlink -f`, `sync -f` and
  `install -d`. It aborts when an existing directory under `~/.bigbud/agent` is not mode 700.
- Every SSH failure becomes "The SSH setup command failed (exit N)" and remote stderr is dropped
  (`apps/server/src/remote-agent/remoteAgentFailure.ts:4-6`).
- The remote keeps at most two build payloads. When both slots are occupied and the predecessor
  cannot be safely retired, installation stops with a capacity error
  (`apps/server/src/remote-agent/remoteAgentInstall.capacity.ts:22`, `:42`).
- Install is reachable only from the UI dialog through the `server.installRemoteAgent` RPC
  (`apps/server/src/ws/wsExecutionTargetVerification.ts:99`). It stages the build only; activation
  happens on the next connection (`:125`).
- No supported manual route exists. An undocumented legacy adoption path accepts an executable at
  `~/.bigbud/agent/bin/current` on a remote with no registered current build. It pins the adopted
  build to `unknown-legacy-owner` (`apps/server/src/remote-agent/remoteAgentLegacyBinding.ts:169`),
  which can block later retirement. It must not be documented as the manual route.

Hypothesis, not yet proven: the glibc floor is the most common failure on real servers. Phase 1
must capture real error output to test this hypothesis; static-build work does not depend on
proving it is the most common cause.

## Goals

- A failed install reports the real remote cause in the app and the CLI.
- A user can place the agent on the remote by hand and bigbud adopts it as a normal managed build,
  with signature-backed trust, no upload, and no legacy pin.
- A user or agent can run one command that installs, or replaces, the agent for a target.
- Replacing an existing install retires the old build when it is safe, and reports clearly when
  retirement is deferred because live work still uses it.
- The released agent runs on any supported Linux distribution regardless of glibc version.

- Later phases: remote terminal work and supported provider turns survive laptop disconnection,
  and the normal bigbud UI catches up when reconnected.
- Eventually, explicitly enabled remote workflows continue without the laptop.

## Non-Goals

- macOS or Windows remote hosts.
- Installing an agent whose bytes do not match a signed release manifest, except through the
  existing explicit development-artifact setting.
- A remote-side download script that writes the installation registry. Authorized desktop
  backends coordinate installation-registry mutations through remote CAS. TypeScript is the only
  writer of its backend state root; Rust owns PTY/process state only.
- Killing live remote terminals or processes to force a replacement.

## Current State

- Install transaction: `makeRemoteAgentInstallManager().install`
  (`apps/server/src/remote-agent/remoteAgentInstallManager.ts:196`). It resolves the artifact,
  downloads bytes on the desktop (`:209`), reserves a registry stage (`:215`), uploads and checks
  (`:246`), then publishes the stage.
- Remote layout: `~/.bigbud/agent/bin/<version>/<sha256>/bigbud-remote-agent`, mode 700, owned by
  the account. The upload script is already idempotent when identical bytes exist at that path
  (`apps/server/src/remote-agent/remoteAgentInstall.ts:179`).
- Trust: artifacts are selected from the signed manifest and checked by size and SHA-256 before
  use. The candidate is executed with `--check` and its identity is compared with the manifest.
- Supported targets are hardcoded to the two glibc triples
  (`packages/shared/src/remoteAgentArtifact.ts:5`, `:48-51`, `:98`).
- The server CLI already has subcommands (`apps/server/src/cli/cli.ts:332-343`) and ships as the
  `bigbud` binary (`apps/server/package.json`).

## Decisions

These were agreed with the user on 13 November, 2026. They follow herdr's design, which was
checked against herdr-core's `docs/security.md` and `docs/machines.md` and its published
`releases.herdr.dev/core/install.sh` and `releases.herdr.dev/app/install.sh`.

### D1: The CLI reaches the backend through an owner-only local socket

- The backend opens a dedicated Unix domain socket inside a mode 700 directory under the state
  directory. On Windows it uses a named pipe whose access rules allow only the current account.
- No secret is written to disk. The trust boundary is the user's OS account, as in herdr, whose
  core uses an account-only socket and has "no separate API password or per-client permission
  check".
- The socket accepts only remote-agent operations: `status`, read-only `doctor`, `install` and `install --replace`.
  It is deliberately separate from the backend lock's existing control port and secret, which
  can shut the backend down.
- Agents running inside bigbud threads do not use the CLI. They call a capability tool, which
  already has per-thread authentication through `ThreadOrchestrationToolAuth.ts`. The CLI serves
  people and agents running outside bigbud.
- Rejected: reusing the lock file's control secret, because it grants shutdown authority. Rejected:
  a token file for the WebSocket RPC, because it puts a full-access credential on disk.

### D2: A `bigbud` launcher is placed on PATH the herdr way

- The launcher goes into `~/.local/bin/bigbud` on macOS and Linux. It is created only when no
  other `bigbud` command exists, matching how herdr creates `hc` only when none exists.
- Shell startup files are never edited. When `~/.local/bin` is not on PATH, the user is told to
  add it, as herdr's installers do.
- Two entry points create it: a Settings action named "Install command-line tool", and the
  existing desktop install script.
- The launcher runs the server CLI already bundled in the app, so nothing extra is downloaded.
  On Windows the installer adds it to the user's PATH.

### D3: The remote install script lives on bigbud.app and pins the selected artifact

- The script is served from `https://bigbud.app/remote-agent.sh`. Binaries and the signed manifest
  stay on GitHub releases. The same script is also attached to every release so older app
  versions keep a matching copy.
- The remote agent must satisfy negotiated protocol/capability compatibility; exact app-version
  equality is not required for every connected client. The script takes `BIGBUD_AGENT_VERSION`
  from the verified selected artifact. When
  an install fails or a user chooses manual install, the app shows the exact command with the
  version already pinned and a copy button, the way herdr shows "what to run in your own
  terminal" for steps that need a person.
- Like herdr's installer, the script reads the release manifest, verifies the download's SHA-256,
  stages bytes in a private inbox, and reports failures plainly. The app verifies signature-backed
  identity before executing the candidate; the script does not execute downloaded bytes.
- The website's install button stops fetching scripts from the repository's `main` branch on
  raw.githubusercontent.com and points at bigbud.app instead.

### D4: glibc builds are dropped after one transition release

- The first release with static musl builds also ships the glibc builds, so app versions that only
  recognise glibc targets still find a match.
- The following release ships musl builds only. Its manifest, release workflow stop producing glibc triples. The shared parser retains historic triple
  compatibility for pinned releases and cleanup, while new selection prefers musl.
- Remotes still running a glibc build are moved to musl by the normal automatic update, because
  the new build has a different digest.

### D5: The CLI skips consent for hosts already approved in the app

- No per-host consent record exists today. The in-app dialog asks before the first install, and
  the automatic update coordinator then upgrades known hosts without asking again.
- "Already approved" is derived from existing state, without new storage. A host counts as
  approved when it is a saved remote project whose connection method is the bigbud remote agent,
  or when its remote registry already holds a managed build.
- For an approved host, `bigbud remote-agent install` and `--replace` run without a prompt.
- For any other host, the CLI asks interactively. In a non-interactive shell it refuses unless
  `--yes` is passed, matching herdr's `--install` flag for scripts.
- The capability tool follows the same rule, so an agent never installs on an unapproved host
  without the user's consent in the thread.

### D6: The app owns clean installation and replacement, with a manual VPS fallback

- The app must offer Install, Update/Replace and Copy remote command actions for a remote VPS.
  Manual commands are available proactively as well as after a failed automatic operation.
- App installation and replacement use the same transaction as the CLI: verify, stage, connect,
  activate, then retire unused builds. Repeating an operation for the same build is safe.
- The copyable command runs in the VPS terminal and pins the artifact version selected by the
  app. It supports both a fresh install and staging an update to an existing managed install.
- Under the coordinated desktop-writer design, the remote script stages bytes only. Its output and
  the app must explicitly say to return to bigbud and choose Finish install/update to register
  and activate them. Downloaded or staged must never be presented as an active update.
- Failed downloads, verification failures and interrupted staging preserve the working build.
  Concurrent script and app operations must not overwrite a running binary or publish partial
  bytes; use temporary files and coordinated publication of verified immutable build paths.
- Report separately whether the new build is active and whether old-build cleanup is deferred.
  Live work is never killed to make replacement succeed.

### D7: Hybrid runtime with remote-owned state — supersedes Rust-heavy design

- Rust manages base installation, launch/probe/proxy, terminals and filesystem/process facilities.
- A remote deployment composition of the existing TypeScript backend owns provider semantics,
  canonical conversations/SQLite, approvals, receipts and applicable services on the VPS.
- The UI connects to each remote backend through SSH; it does not duplicate canonical remote
  conversation state in the laptop backend. One backend/state-root authority serves multiple clients.
- Package the existing headless backend as a measured control before trimming its composition.
  There is no commitment to a tiny extracted microservice, Rust provider drivers, Rust canonical
  reducers, per-provider helper ABI or second Rust workflow scheduler.
- Support OpenCode v2; remove legacy OpenCode selectable registration/capability claims and
  investigate stored state/text-generation consumers before removing remaining implementation.
- Install the optional backend for persistent chat and only selected vendor tools on each VPS.
  New remote threads use this ownership; existing paths are not silently migrated.

### D8: Boot startup is an opt-in account service — agreed

- Offer automatic backend startup after VPS reboot during setup; install/enable it only when
  the user opts in. Explain systemd user-service and lingering prerequisites and give exact
  remediation when unavailable. No silent privilege escalation or root-owned installation.
- Without boot startup, explicit backend launch/re-adoption remains supported and the Rust-only
  terminal/filesystem tier stays usable. Enabling a service does not resume interrupted turns
  automatically or imply that processes survived a reboot.

### D9: Updates preserve live work unless interruption is explicitly confirmed — agreed

- Automatic runtime updates defer activation while turns, valid pending approvals or other
  blocking work remain. Staging is allowed within capacity limits; a generic update request is
  not consent to terminate work.
- An explicitly requested interrupting update needs a separate confirmation naming affected work.
  Record that consent against the update operation ID; agents and unattended calls cannot infer
  it. Cancellation/drain must settle or report uncertain outcomes before replacement proceeds.
- Independent Rust user terminals stay alive across TS runtime updates; interruption consent for
  backend work does not authorize killing those terminals.

### D10: Update requests require authenticated setup authority — agreed

- Any client with authenticated setup authority may request the shared serialized drain/update
  operation. Ordinary viewers cannot stage, activate or interrupt an update.
- Enforce authority on the backend/control boundary, not only UI controls. Concurrent authorized
  clients observe the same operation/result; conflicting requests reconcile instead of launching
  another updater. Setup authority alone does not supply D9 interruption consent.
- Within SSH account trust, client identity is for audit/coordination; viewer restrictions govern
  application sessions and cannot revoke a user's independent OS/SSH authority.

## Phases

### Phase 1: Report the real failure

Goal: make every install failure diagnosable before changing behaviour.

- Capture a bounded, control-character-stripped tail of remote stderr for install, check and
  platform probe commands. Changed `outputMode` for those commands so stderr is retained.
- Map known failures to plain messages: glibc version too old, missing GNU tool, directory
  permission mismatch, upload timeout, capacity deferred, unsupported platform.
- Add a pre-flight probe that reports `ldd --version`, required tool presence and existing
  directory modes before uploading.
- Keep scripts and tokens out of user-visible messages, as the current sanitiser intends.

Files: `remoteAgentFailure.ts`, `remoteAgentInstall.ts`, `remoteAgentPlatform.ts`, new
`remoteAgentInstall.preflight.ts`.

Exit: a failing install against a glibc 2.31 container shows a message naming the glibc floor.

### Phase 2: Static Linux build

Goal: remove the glibc floor.

- Add `x86_64-unknown-linux-musl` and `aarch64-unknown-linux-musl` to the release build and the
  signed manifest. Kept the glibc assets for one transition release so older clients still find a
  match, then removed them in the next release, as decided in D4.
- Extend the shared target triple type, resolver and validator to prefer musl when present.
- Verify in CI that the agent builds, passes its Rust tests, and runs `--check` on Alpine,
  Debian 11 and Rocky 8 containers.

Decision gate: the agent's file locking, PTY and process code must pass its existing Linux tests
under musl before the manifest prefers musl.

### Phase 3: Adopt pre-placed bytes

Goal: make manual placement a first-class install route that reuses the managed transaction.

- Before uploading, probe the managed build path. When an owned, mode 700 file with the expected
  size and SHA-256 exists, skip the download and upload. Otherwise inspect the manual inbox
  before downloading. Reserve capacity and publish trusted bytes before the normal identity check.
- Publish `remote-agent.sh` on bigbud.app and as a release asset, as decided in D3. It
  detects the architecture, reads the release manifest for `BIGBUD_AGENT_VERSION`, downloads the
  matching binary, verifies its SHA-256, and places it in the private inbox specified in the implementation contract below with
  mode 700. The app performs trusted promotion and `--check`. It prints the next step. It never touches the registry or the `current` link.
- Add Install, Update/Replace and Copy remote command actions in the app, including failure
  recovery. Commands are version-pinned and usable on fresh and previously installed VPS hosts.
  Provide Finish install/update for manual staging, with the explicit activation boundary in D6.
- Trust is unchanged: bigbud only promotes bytes whose hash matches the signed manifest.

Exit: on a fresh container, running the script and then the app's Install performs no upload and
reaches a ready connection.

### Phase 4: Install and replace from the CLI

Goal: one command for users and agents.

- Add `bigbud remote-agent status <target>` and `bigbud remote-agent install <target>
[--replace] [--yes]`.
- The command talks to the running backend through the owner-only socket from D1, so the
  registry mutations coordinate across backends and each local connection pool has one owner. If no backend is running, it fails
  with a clear message instead of writing state.
- Add the PATH launcher from D2 through a Settings action and the desktop install script.
- Install performs stage, connect and activation in one call, rather than stopping at "staged".
- `--replace` retires non-current builds through the existing retirement flow after activation.
  When the new build is active but old work pins the predecessor, report active with cleanup
  deferred. Report replacement deferred only when activation itself cannot complete.
- Consent follows D5. Approved hosts install without a prompt. Unapproved hosts are asked, and
  non-interactive runs need `--yes`.

Decision gate: the launcher must be proven to start the bundled server CLI from the packaged app
on macOS, Linux and Windows before the Settings action ships. Windows: Deferred: Windows clients
dropped for the remote backend (decision 2026-11-27).

### Phase 5: Agent capability

Goal: let agents request install or replacement.

- Expose `remote_agent.install` and `remote_agent.status` as bigbud capability tools that call
  the same server operation as the CLI. They authenticate with the existing per-thread tool
  credential, not the CLI socket, as decided in D1.
- Apply the D5 approval rule. Unapproved hosts require explicit user consent in the thread.

### Phase 6: Harden persistent terminals and reconnection

Goal: leave terminal work running and reattach predictably. Depends on reliable installation
and replacement from phases 1–4; phase 5 can ship independently.

- Audit existing supervisor, PTY ownership, replay and shutdown behavior before extending it.
  Reconcile the existing remote disconnect and recovery plans with this phase.
- Define Detach versus Stop, reconnect backoff, authentication recovery and discovery after
  restarting the local backend. Never retry an uncertain process launch blindly.
- Bound output, logs, retained sessions and disk consumption; report replay gaps explicitly.
  Add status/doctor diagnostics for versions, active work and actionable connection failures.
- Preserve live work during updates by deferring activation or retirement when necessary.
  Surviving a remote reboot or supervisor crash is distinct from surviving a client disconnect.

Likely modules: `crates/bigbud-remote-agent/src/supervisor`, `src/pty`,
`apps/server/src/remote-agent`, and the web terminal controls. Use these existing boundaries and the concrete contract below.

Tests and exit: network loss, app closure and local backend restart leave supported terminals
running and reattach correctly; Stop terminates the intended work; noisy output stays bounded.
Test Linux remote hosts with macOS, Linux and Windows clients. Record unsupported cases.
Windows clients: Deferred: Windows clients dropped for the remote backend (decision 2026-11-27).

### Phase 7: Remote-owned TypeScript backend

**Status (18 November 2026):** implemented and committed on `dev` as increments 1–6 of the
[remote completion plan](2026-11-17-remote-completion-plan.md); M1–M3 pass live on arm64 Lima.
Open: provider conformance with real credentials, real VPS and x86_64, packaged-app runs, and a
live re-run of the fixes so far verified by focused tests only.

Goal: persistent chat uses the existing provider and orchestration implementations on the VPS.
Production delivery depends on phase 6. Run the isolated packaging control experiment in parallel
with phases 1–3; it does not depend on terminal persistence. Before phase 7, complete legacy
OpenCode selection cleanup as its own validated change, preserving historical decoders.

1. Package the existing server with its private JS runtime and actual dependency closure in a
   disposable Linux state root. Include native modules, SQLite worker and required runtime files.
   Do not assume `bin.mjs` alone is deployable. Measure full-backend baseline first.
2. Add a `remote` composition root in `apps/server` using shared implementations. Replace
   unavailable desktop services with typed-unavailable capability layers; avoid copying adapters
   or extracting a new session microservice before measurements establish a need.
3. Remote backend owns its SQLite conversation/event database, receipts, provider sessions,
   approvals, recovery and applicable scheduling, settings and project services. Rust owns base
   installation, PTYs, filesystem/process facilities and backend launch/probe/proxy primitives.
   Existing TS adapters own SDK/protocol children under the process ledger's cleanup contract.
4. Add host-scoped connections to the web client. UI attaches through SSH to the remote backend;
   it does not import remote conversation events into the laptop's canonical database. Namespace
   caches, delivery cursors, query keys and commands by backend identity and thread/project ID.
   A new laptop loads the remote backend's snapshot and delivery tail. Offline reading is not
   implicitly provided by this design.
5. Give the backend an independent lifecycle and exclusive state-directory lock. It must survive
   desktop disconnects and Rust build replacement. Use stable launch identity and re-adoption;
   validate PID/start identity and authenticated readiness, never trust a stale PID file. Prototype
   detached daemon/service behavior, crash cleanup and logout survival before choosing packaging.
6. Separate client transport from provider callbacks. Implement owner-only Unix-socket HTTP/WS
   client transport behind SSH/proxy, plus loopback TCP for per-thread-authenticated provider
   tool callbacks that require a host/port. The callback listener rejects client RPC and `/ws`.
   If Unix-socket support is unavailable, client loopback RPC requires explicit authentication;
   an unset auth token is a remote-mode startup error. Test the listener route allow-lists.
7. Support the nine current provider paths: codex, claudeAgent, cliProxy, copilot, cursor, devin,
   muse, opencodeV2 and pi. Remove legacy `opencode` from selectable registration/capability claims
   and new configuration, but KEEP `opencode` in historical decode schemas. Introduce a separate
   selectable-provider list. Audit legacy text-generation consumers before removing the remaining
   manager. Existing stored IDs require explicit migration/unsupported guidance; never silently
   reinterpret old sessions as v2. Preserve v2 preview/version and feature restrictions until
   conformance work explicitly changes them.
8. Package adapter support for all nine at persistent-chat launch. Provision only selected
   vendor CLIs and required dependency closures; reuse compatible remote tools. Audit eager
   imports/probes so absent unselected Copilot/Pi/etc. do not prevent bootstrap. Shared SDK code
   may ship in the backend; that does not authorize installing every vendor executable.
9. Stage signed immutable backend/runtime archives privately with no VPS-side package lifecycle
   scripts. Record provenance, lock concurrent setup, pin versions used by live sessions, and
   preserve user-managed installations. Provider auth stays on the VPS; missing/expired auth is
   an explicit needs-auth state with manual headless instructions or supported login flow.
10. Reuse remote command receipts, transactional canonical event commits and delivery cursors.
    Test concurrent clients without introducing a separate Rust chat journal or cross-language
    canonical reducers. Scope mutations to authorized remote clients; use targeted fencing where
    existing server serialization does not suffice. Do not prescribe arbitrary controller leases.
11. Disconnect preserves live turns and valid SDK approval callbacks. Backend crash is a different
    event: reap children according to current ledger policy, surface interrupted/unknown outcomes,
    reject stale approvals and never blindly re-dispatch external provider requests.
12. Audit bounded ingestion and slow-client behavior, database/event retention, quota enforcement
    and compaction space. Reusing the backend does not establish bounded memory automatically.

Ownership defaults: remote projects, threads, project notes/Kanban and provider settings live on
that backend where those services exist. Global laptop notes/settings remain laptop-owned. Do not
implicitly copy either. Browser/computer-use advertise unavailable in the initial remote profile;
a remote browser can be a later explicitly provisioned capability. Retire old Codex-over-SSH only
for newly created persistent sessions initially; existing sessions keep their original path.

Likely files: `server.ts`, new `server.remote.ts` composition, `server.providerLayers.ts`,
`ProviderAdapterRegistry.ts`, `OptionalProviderComposition.ts`, startup configuration, web RPC
client/delivery cursor and backend-scoped state, desktop SSH bridge, packaging scripts and manifests.
Use existing `OrchestrationEngine.commandProcessing.ts`/`.commit.ts` rather than duplicate them.

Exit: compare baseline and remote composition on Linux with protocol, SDK and ACP examples, then
complete all nine provider conformance rows. Two clients recover normal chat after 30 minutes
of disconnection, answer an approval once, and deduplicate the same command ID. Crash, disk-full,
stale approval and missing optional dependency tests pass with explicit failure states. Record
compressed/installed/staging bytes, idle and active process-tree memory, CPU, readiness latency,
reconnect latency and DB growth on small and realistic histories. No footprint guarantee yet.

### Phase 8: TypeScript-owned remote orchestration and peer connections

**Status (18 November 2026):** implemented and committed (`25f359aebc`, `e312c2fa1f`,
`a216835c89`, live fixes `d220098854`, late refusals `f49e521f6e`); the M6 live re-run passes on
arm64 Lima ([report](../reports/2026-11-18-p8-live-acceptance.md)). Not covered: the Settings >
Peer hosts UI live, approval waits on the worker, grant expiry, two physical laptops, x86_64.

Goal: remote workflows continue across multiple VPSs without a laptop relay. Depends on phase 7
proving remote ownership/recovery; reuse the same TS scheduler and coordination services.

- Keep one authoritative remote coordinator per workflow and ordinary remote child threads on
  worker backends. Persist dispatch IDs, destination identity, child receipts and completion
  delivery. Retry status/follow operations, never launch duplicate children on an uncertain send.
- Introduce a peer-connection abstraction carrying host identity, scoped authority and namespaced
  idempotency keys. SSH is an initial transport option, not an inherent workflow requirement.
  Reuse existing authenticated reachability where possible; paired application transport needs
  its own reviewed authentication and endpoint design before enablement.
- Require coordinator-to-worker reachability only for cross-host autonomous workflows. Ordinary
  multi-VPS sessions need laptop-to-VPS access only. Preflight each hop from the coordinator,
  verify host identity and grant scopes, and provide exact manual setup if unavailable.
- For SSH setup prefer existing configuration. An optional dedicated key is generated on the
  coordinator after approval; only the public key is authorized on workers. Do not copy private
  keys, forward laptop agents, disable host verification or silently grant unrestricted access.
- Scope delegated tools to approved hosts/workspaces/providers, propagate the caller's narrower
  permissions, and preserve origin identity. Revoke peer access independently from deleting a
  local saved connection. Account-level SSH access remains the outer trust boundary.
- Persist cancellation intent, display cancel-pending during partitions, and resume following
  durable child records after coordinator restart. No automatic coordinator failover; permanent
  host loss needs explicit worker inspect/stop recovery. Do not infer cancellation from silence.
- Transfer bounded result summaries and explicit attachments; do not assume shared filesystem
  paths or automatically synchronize repositories. Keep credentials on the execution host.

Likely modules: existing TS orchestration/tools, new server peer transport/follower services,
contracts, backend-scoped UI and SSH setup. Rust supplies transport/process primitives without
becoming a second workflow scheduler.

Exit: two VPS workers and two clients; disconnect both clients and observe completion or explicit
approval wait. Inject partition before/after acceptance, lost results, coordinator restart,
revocation and cancellation; verify one child launch and one result delivery per durable identity.

## Phases 1–6 Implementation Contract (Restored After Architecture Rewrite)

- Preflight/install/check diagnostics retain at most 8 KiB sanitized stderr, with secret redaction
  and terminal-control stripping. A missing `ldd` is informational for musl; report required GNU
  tool prerequisites explicitly rather than claiming static linking removes shell dependencies.
- Manual script publishes verified-size/hash bytes only to an owner-only
  `~/.bigbud/agent/inbox/<sha256>/` using private temporary files and atomic publication. Never
  execute the download or write registry/current selectors. The app verifies signature trust
  before identity execution and promotes through managed capacity/reservation checks.
- Keep inbox outside managed `bin`: `remoteAgentInstall.orphan.ts` can reclaim unregistered
  managed payloads. Allow one completed candidate plus one bounded in-progress download; reuse
  identical candidates and report conflicts instead of deleting unknown content. Interrupted
  adoption preserves the candidate and working build. Lock order: inbox publication/claim first,
  short registry CAS second; never hold a registry lock during download or reverse that order.
- Share `remoteAgentInstall.operation.ts` across app/CLI/tools. Results: staged, active, deferred,
  failed, uncertain; include operation ID and separate cleanupDeferred. Poll accepted operations
  after lost replies before retrying. CLI JSON mode and exit codes: 0 active, 2 consent required,
  3 deferred, 4 failed, 5 uncertain, 6 backend unavailable.
- Local-control framing: 64 KiB request cap, 16 concurrent clients, 5-second admission deadline,
  allow-list install/status/read-only doctor. Return operation IDs for long work. Resolve saved
  target IDs or unambiguous SSH aliases; reject arbitrary command fragments.
- Consent is bound to verified host/account identity, not a registry from another target.
  Agent installation consent never grants backend-runtime or vendor-tool installation consent.
  Phase-5 install capability installs only the Rust base; expose separate explicit setup actions.
- Reconnect transient failures with jittered 1/2/4/8/16/30-second delays, ten attempts/episode;
  stop for authentication/host-key failures. Manual retry/network recovery starts a new episode.
  Reattach by epoch/generation/resource identity; never repeat an uncertain launch.
- Extend paginated PTY inventory (100/page) and output cursors with explicit gaps, bounded by the
  existing 4 MiB output suffix. Decide owner-store placement with phase 7 before extending schema:
  laptop-executed projects use existing ownership; remote-owned threads store ownership remotely.
  Any Rust-resident inventory remains authoritative for actual live PTYs.

## Phase 7 Detailed Boundaries And Acceptance Additions

- **Work order:** packaging baseline; remote composition/lifecycle; multi-backend client;
  selected-provider provisioning; complete provider conformance. An internal prototype slice
  does not reduce the nine-provider release scope.
- **Terminal independence:** baseline may include node-pty as a measurement control, but final
  remote composition delegates all user-visible PTYs to the local Rust supervisor socket and
  excludes node-pty if no other verified consumer requires it. Remote backend owns thread-terminal
  bindings; any attached laptop can discover them. Backend update AND backend kill/restart leave
  user terminals alive and reattachable from another laptop. Provider SDK children remain governed
  separately by the TS process ledger; never reap independent Rust terminals with those children.
- **Stable backend lifecycle:** launch detached outside Rust process-operation/PTY accounting.
  Place lock/socket/start-token records outside rotating generation directories. Do not pin a
  Rust generation forever merely because it launched the backend. Remote startup does not need
  desktop fd-5 lifecycle hints or fd-6/7 handoff. Only one process owns backend.lock/state root.
  Prototype an account-scoped service supervisor with at most five crash restarts in five minutes,
  then needs-repair; do not restart provider turns. A restart-disabled path must still reap dead
  backend children safely. Boot startup follows the opt-in account-service policy in D8.
- **Tunnel owner:** laptop backend owns SSH tunnels and exposes authenticated per-host WebSocket
  and HTTP byte-relay endpoints to the UI. Reuse host-key validation and SSH reconnect. Relay
  stores no canonical remote events and cannot dispatch provider work itself. Attachments/assets
  and HTTP origins must route by host as well as WS. Browser/mobile clients require access to
  this relay; they cannot establish SSH themselves. Keep this limitation visible.
- **Authentication:** remote Unix account is trust unit. Client IDs identify/audit connections,
  not credentials. Authenticate client RPC even on loopback fallback; scoped per-thread callback
  credentials are not full client credentials. Application revocation cannot revoke SSH access.
- **Workspace modes:** reserve canonical host/account/realpath identity for one runtime mode.
  Refuse creating a remote-owned project on an existing laptop-runtime workspace until explicit
  conversion while idle. Add shared remote reservation evidence; two laptop databases alone
  cannot establish exclusivity. Test aliases/symlink paths and concurrent conversion attempts.
- **Handshake:** add a minimal pre-command descriptor returning host identity, backend version,
  RPC schema revision and capabilities. Each client declares a supported revision range; refuse
  incompatible clients with update guidance (do not promise read-only compatibility without its
  own schema tests). Updates never downgrade automatically to match an older client.
- **Safe update drain:** first reject new turns/commands and pause scheduler admission globally.
  Drain in-flight commands, tool callbacks, turns, queued deliveries that can dispatch work and
  provider children before activation. Independent Rust user terminals do not block TS activation.
  Held scheduled/queued work stays durable for the new runtime; it must not deadlock drain.
  Pending approvals block automatic activation. Explicit interruption follows D9; update
  authorization and cross-client serialization follow D10.
- **Writers/retention:** authorized desktop installer publishes backend archives through shared
  remote CAS; remote TS backend is the single writer for managed provider provisioning. Runtime
  archive retention is separate from the agent two-build bound: retain active, previous rollback
  and any pending/in-use runtime; prune only unreferenced completed versions after durable commit.
- **Provisioning tiers:** backend signed archive (runtime/native workers), optional backend
  externals (e.g. Copilot/Pi closure), vendor programs. Each provider gets a versioned recipe with
  OS/arch/libc, integrity/provenance, auth, path discovery and manual fallback. No uncontrolled
  lifecycle scripts during backend setup. If a vendor requires an installer script, make that a
  reviewed provider-specific action with separate consent and provenance, not a hidden exception.
- **Daemon discovery gate:** prove login-shell PATH/version-manager tools are found under
  noninteractive SSH and service startup; report missing prerequisites and preserve explicit paths.
- **Migration disk gate:** while old backend is stopped, require available space for DB+WAL,
  consistent backup, staged runtime, temporary migration/restore files and a configured reserve
  (initially max(256 MiB, 20% of DB+WAL)). Refuse before outage if the estimate cannot be satisfied;
  recheck under maintenance lock before migration. Test insufficient space and interrupted restore.
- **Peer endpoint:** phase 8 uses a separate narrow authenticated endpoint for allow-listed
  delegation/status/follow/cancel operations; peer credentials never authorize full client RPC.
- **Live release matrix:** dated provider/version/OS/arch/libc/account test results, with secrets
  excluded. All nine must pass advertised combinations; one failing required provider blocks
  persistent-chat release. CI mocks do not substitute for vendor-runtime acceptance.

| Service                                                                  | Authority in initial remote composition                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Conversations, project notes/Kanban, provider settings, titles/summaries | Remote backend                                                |
| Thread pins, organization, snooze and watches for remote threads         | Remote backend                                                |
| Remote project automations and scheduling                                | Remote backend, explicit enablement                           |
| Skills/agents and workspace discovery                                    | Remote filesystem/backend                                     |
| Memory/learning for remote threads                                       | Remote backend if enabled; no laptop-memory merge             |
| UI theme, layout, keybindings, connection catalog                        | Client/laptop                                                 |
| Global notes/Kanban                                                      | Backend where created; explicitly labeled, no automatic merge |
| Analytics                                                                | Disabled in remote profile unless explicitly consented        |
| Browser/computer use, mobile remote control, OS open/lifecycle hooks     | Typed unavailable initially                                   |
| Cross-backend thread tools                                               | Typed unavailable until phase 8 peer support                  |

## Risks And Decision Gates

- Phases 1–6 are independent of the backend architecture and can ship first. Their existing
  installation trust, CAS, capacity and retirement guarantees remain mandatory.
- Runtime tiers have separate compatibility: static Rust portability does not certify the
  private JS runtime, native addons or provider tools on Alpine/older Linux/ARM64.
- Full-backend packaging is the control experiment. A small extracted service is not promised;
  extract only if measured size, memory or startup costs justify it.
- Verify Node/Bun/runtime choice against current server APIs and native dependency ABI. Package
  signed per-platform archives with recorded versions, dependency/license review and trust roots.
- Rust and TypeScript artifacts have independent immutable versions. Base replacement must not
  kill chat; runtime activation defers while live work exists. Session pins must be visible to
  every controller, not just one laptop's owner store. Preserve remote registry CAS.
- One backend version/state-root lock at a time. Before migrations record a consistent offline
  database backup or prove backward schema compatibility. An incompatible downgrade refuses
  startup; no rollback that silently loses acknowledged data or duplicates provider effects.
- Mixed clients use negotiated capability/protocol support. Incompatible clients get update
  guidance; do not oscillate the remote backend to match whichever laptop connects last.
- Legacy OpenCode cleanup requires consumer/state migration evidence; do not break legacy text
  generation or silently alias old sessions. Runtime support inventory must match actual adapters.
- Detached launch does not by itself prove logout survival, restart ownership or orphan cleanup.
  Verify systemd user/linger policies and restricted-host behavior; show targeted recovery steps.
- Offline approvals depend on provider request validity. Backend restart does not reconstruct
  live SDK callbacks just because an approval row is durable.
- Resource limits and minimum VPS/distro claims must be measured. Provider process memory is
  separate from backend overhead. Include global bounds, slow consumers, logs, disk-full and
  temporary migration/compaction/rollback space; reject unbounded queues at busy ingestion seams.
- New persistent remote threads first; existing sessions retain current semantics. No automatic
  production migration is authorized by this plan. Broader history migration needs its own design.

## Testing And Validation

- Installation: focused failure/preflight/artifact tests, inbox trust and race tests, two-build
  capacity, manual staging/adoption, interrupted downloads and stale-state reconciliation.
  The script never executes untrusted downloaded bytes; app adoption verifies before `--check`.
- Packaging: real platform archives with native PTY, SQLite worker and optional dependencies;
  verify runtime signature/hash, extraction path safety and bootstrap with unselected tools absent.
- Terminal: detach/Stop semantics, reconnect cursors, replay gaps, local restart and logout survival.
- Providers: generate coverage from the nine actual supported registrations. Test install reuse,
  auth required/expired, text, supported attachments, tools, approvals/questions, cancellation,
  disconnect replay, duplicate receipt and version rejection. Unsupported features are explicit;
  an unsupported-provider response is not a passing provider integration row.
- Multiple clients: backend-scoped IDs and caches, fresh laptop without original DB, snapshot-tail
  consistency, concurrent commands, late approval reply, deletion, remote-owned notes/Kanban,
  route/host-key changes and client version skew.
- Faults: distinguish transport loss from backend/provider death. Prove no automatic uncertain
  redispatch, no stale callback responses and no orphaned children after crash recovery.
- Lifecycle/authority: opt-in/opt-out boot service, missing linger/user manager, reboot and
  explicit-launch recovery; server-side viewer denial, concurrent authorized update requests,
  missing/stale interruption consent and pending-approval preservation during automatic updates.
- Updates: Rust replacement during chat, backend update while busy, concurrent install/cleanup,
  schema downgrade refusal and failed trial recovery without losing acknowledged state.
- Cross-host: partitioned dispatch/follow/cancel, peer permission narrowing/revocation, coordinator
  restart and lost completion. Verify scheduling does not require any laptop to stay connected.
- Measure baseline vs remote composition on disposable Linux x64 hosts (ARM64 before certification),
  cold/warm runs, small/large DB and 1/4/8 concurrent sessions. Report runtime-only and inclusive
  process-tree memory separately; do not claim every provider workload fits a 1 GB VPS.
- Run focused `bun run fmt:check <paths>`, explicit `oxlint` paths, affected configured package
  typechecks, server Vitest via `bun run --cwd apps/server vitest run <files>`, and web browser
  tests via `bun run --cwd apps/web test:browser <files>`. Never use `bun test`.
- Rust: crate-scoped formatting, Clippy and relevant tests; include protocol crate when changed.
  Enforce 400-line authored source/test limit. New Rust dependencies need mandated review/approval.
- Full-workspace checks require approval; commits and pushes require fresh separate approval.
  Planning validation is documentation-only. Record actual implementation test results by phase.

## Acceptance Criteria

- App, CLI and capability paths share safe install/replace with truthful staged/active/deferred/
  uncertain results. Manual pinned VPS command works on fresh and existing managed installations.
- Static Linux base passes advertised platform checks; old glibc assets stop after the transition
  release while historic manifests/installed builds remain readable.
- Interrupted installation preserves working state. Live work pins old versions; a third build
  request defers rather than evicting either live build. Active-with-cleanup-deferred is distinct
  from activation-deferred. Missing supervisor evidence is never proof work is idle.
- Local launcher reports PATH remediation and respects existing commands; packaged launch works
  on macOS/Linux/Windows without bootstrapping a second backend.
- Persistent terminals survive client disconnect and have explicit Stop and bounded replay.
- One remote TS backend owns its DB/services per state root and serves multiple clients through
  backend-scoped UI connections. No laptop canonical conversation import or Rust duplicate store.
- All nine supported providers, including OpenCode v2, pass real conformance on advertised tuples.
  Legacy OpenCode is removed from selectable registration; existing data/consumers handled safely.
- Only selected providers are provisioned; existing compatible tools and managed installs are
  reused across reconnects, restarts and switching. Unselected dependencies do not break bootstrap.
- Closing a laptop preserves remote work and valid approval waits. Backend death reports
  interruption/uncertainty with no blind turn replay. Existing receipt/event semantics are shared.
- Rust base updates preserve chat or defer. TS runtime activation waits for safe idle unless
  separately confirmed interruption follows D9; schema
  rollback/downgrade tests pass. Credentials and user-managed tools are never overwritten.
- Cross-host workflows continue independently of laptops with scoped peer connections, durable
  child receipts, truthful pending cancellation and restart-follow recovery.
- Boot startup is disabled unless selected; enabling it survives a VPS reboot under supported
  account-service conditions. Disabling/removing startup preserves data and explicit launch.
- Automatic updates leave active turns and valid approval waits intact; an interrupting update
  requires operation-bound confirmation, rejects stale/reused consent and preserves Rust terminals.
- Viewers are denied update operations server-side; authorized clients share one serialized
  update result and cannot bypass separate interruption confirmation.
- Measurements and platform limits are published before footprint/minimum-VPS promises.

## Open Questions

User decisions recorded: OpenCode v2 only; remote backend owns conversation DB and applicable
services; hybrid Rust base plus shared TypeScript backend; all current supported providers at
persistent-chat release; selective once-per-VPS provisioning and multiple hosts/clients.

Engineering gates remain: prove deployable full-backend baseline and remote composition, actual
socket/SSH transport support, detached lifecycle and logout survival, provider/platform coverage,
legacy-state cleanup and safe update schemas. Exact resource budgets follow measurements.
Offline conversation reading, automatic coordinator failover, old-thread migration and remote
browser/desktop automation are not implied; design them separately if later requested.

### Product decisions resolved

D8–D10 record the user's approval of opt-in boot startup, explicit confirmation for interrupting
updates, and authenticated setup authority for shared update requests. No product decision from
this review remains open; the engineering proof gates above still apply.

## Implementation Evidence (working tree, 2026-11-13)

Recorded by the remote runtime worker. Nothing here is committed. External gates stay open
until their evidence exists; code-complete phases are not marked complete without it.

| Phase | State     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Open gates                                                                                                  |
| ----- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| P1    | Done      | Bounded sanitized stderr, failure kinds, read-only preflight; no assumed glibc floor (`--check` decides, the highest `GLIBC_x.y` the loader names is reported); glibc 2.31 container exit check                                                                                                                                                                                                                                                                                                                                                                        | None                                                                                                        |
| P2    | Code done | musl builds pass `bigbud-remote-agent` tests in Alpine (188 passed, 0 failed) and Debian glibc (188/0); static `--check` on Alpine, Debian 11, Rocky 8, Ubuntu 20.04 (x64, arm64); `release.yml` split into a reusable remote-agent build workflow                                                                                                                                                                                                                                                                                                                     | Release CI run                                                                                              |
| P3    | Code done | Inbox adoption, app Install/Finish and Copy remote command; `remote-agent.sh` emitted unchanged by the marketing build                                                                                                                                                                                                                                                                                                                                                                                                                                                 | bigbud.app deployment (currently serves its homepage for the script path)                                   |
| P4    | Gate open | CLI exit codes, local-control bounds, D5 consent; `--replace` idle retirement fixed after live failures (stale publication and launch records, then a supervisor socket the agent never unlinks) and passing live in isolated sshd containers (validator p4val5: idle retired with one shutdown and one exact delete, busy kept with its terminal intact); re-stage race hardened; read-only `status`/`doctor`; app Install routed through the shared operation; packaged launcher proven on macOS (signed 0.3.3 app) and Linux (deb and AppImage in Ubuntu 22.04 x64) | Targeted review of the post-review fixes; Windows host acceptance; local-control client defects in progress |
| P5    | Gate open | Tools on Codex, Claude, Copilot, Cursor, Devin, Muse, OpenCode and Pi bridges; saved targets only; 5-second follow fits the 10-second OpenCode tool limit                                                                                                                                                                                                                                                                                                                                                                                                              | Live provider runs                                                                                          |
| P6    | Partial   | Replay-gap resume, bounded jittered reconnect policy, supervisor log rotation at launch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | PTY inventory, Detach vs Stop, terminal diagnostics, in-run log bound, live disconnect tests                |

### Recorded decisions (parent, 2026-11-13)

- Phase 4 gate, per-platform readiness accounting: the Settings action may be offered on macOS
  and Linux only after their packaged launcher evidence and all applicable review fixes and
  checks pass. Windows stays explicitly incomplete and disabled. This does not close Phase 4,
  waive Windows acceptance, or authorize publishing.
- D1 on Windows is provisional, not ship-ready. The current design is a random named pipe plus a
  256-bit token in an endpoint file in the state directory. Node cannot set a pipe DACL, so other
  local accounts may still be able to connect to the pipe; what they lack is the token, so their
  requests are rejected (connection access is not the same as authenticated request acceptance).
  Before Windows ships, owner-only access to the endpoint and token must be verified (native
  ACL verification or equivalently enforced and tested protection), including with a custom
  `BIGBUD_HOME`. Owner verification of `backend.lock` (`readOwnershipLock`) is POSIX-only today
  and belongs to the same Windows item.
- D2 on Windows stays gated: replace `bigbud.cmd` with an `.exe` shim (cmd re-parses forwarded
  arguments, so the `.cmd` must not ship), add the user PATH step to `install.ps1`, and pass real
  Windows acceptance. No Windows installation change is presented as ready. Prerelease channels
  use their release identity's command name (for example `bigbud-beta`) so they never replace
  `bigbud`.

### Astra reconciliation checkpoint (2026-11-13, 18:03 UTC)

This supplements the earlier ledger without replacing its historical evidence. Checks below
were run on the dirty `dev` checkout at HEAD `c651c4a5de69209942368c5fd0bea391efca8ee7`;
nothing was committed, pushed, deployed or published. A passing slice is not a phase exit.

#### Accepted implementation slices

- **CLI Proxy capability correction:** the actual adapter session test confirms the Claude
  bridge exposes `remote_agent_status` and `remote_agent_install`. Both capability Tracks now
  include CLI Proxy. The original assertion failed specifically on the exclusion text before
  correction. Existing input-translation tests moved intact to `Adapter.translation.test.ts`.
  Six focused files/32 tests passed, including capability catalog/overview budgets (1,260 tokens)
  and generated MCP/Pi forwarding. Explicit three-file formatting, lint, length checks and
  configured server typecheck passed. Independent read-only requirements review: no findings.
  This is adapter wiring evidence, **not live provider acceptance**; P5 stays open.
- **Candidate startup/exit proof:** new `remoteAgentSupervisorLiveness.ts` checks private,
  canonical evidence and the expected launch attempt. Readiness requires the held launch lock,
  matching intent and readiness socket; a socket alone is insufficient. Exit requires matching
  intent, a numeric exit receipt and the free lock. `remoteAgentUpdate.prepare.ts` and
  `remoteAgentUpdate.failure.ts` pass the recorded attempt identity.
- **Exact-delete cleanup:** `remoteAgentInstall.retirement.deletion.ts` preserves its signature
  and exact `deleted` stdout. It prunes only canonical, owned, private, empty digest/version/runtime
  directories with `rmdir`. Nonempty directories, logs, foreign ownership, symlinks and concurrent
  entries are preserved. Repeating deletion after directory pruning is supported. Runtime
  directories containing launch evidence intentionally remain; this is not recursive cleanup.
- The adjacent liveness/cleanup slice passed five focused files/27 tests with
  `BIGBUD_TEST_LINUX_DOCKER=1`, including real sockets/locks and existing cleanup/retirement tests,
  with no skips. Review found a native-Linux test-process cleanup issue; it was corrected with a
  single owned Python lock holder and bounded TERM/KILL teardown. The affected Linux file then
  passed 5/5 again. Seven explicit paths passed formatting/lint/diff and the 400-line limit;
  configured server typecheck passed again. Independent final review: no remaining findings.
  Production fingerprints: helper `b69850b7`, prepare `4822d9a0`, deletion `5b5949d0` (SHA-256
  prefixes). These changes postdate the SSH snapshot below.

#### Independent SSH evidence: p4val5

Recorded from `/tmp/bigbud-p4val-FINAL-EVIDENCE.md`; not rerun by Astra. Snapshot copied
17:50:18–17:50:35 UTC, 5,781 files, 257 dirty entries, source digest
`208d531c26876b7b727d20720afc2097c15428090165a92d295c8185897ee54e`.
Retirement source SHA-256 prefix `7b262d9e`; registry-retirement `f10da681`;
built `dist/bin.mjs` SHA-256
`6a61c2f07db72fe5597520a3d57d36c0a31ed70ef48886151ed90ab4f01e47db`.

- `t1` fresh install/replace and `t1b` single-build repeat: active, no deferred cleanup.
- `t2` idle predecessor: one accepted shutdown and one exact delete; binary absent, launch
  proven dead, predecessor null, tombstone without stale failure. The stale socket remained.
- `t2b` repeat: no second shutdown/delete; reservation cleared, remaining state unchanged.
- `t3` busy predecessor: deferred cleanup, terminal and process intact, no shutdown/delete.
- **Excluded:** third-build capacity, retry after an earlier failed retirement, F3/F4 retests,
  x86_64/musl and macOS remote hosts. The five passes do not validate the later Astra
  candidate-wait/directory-cleanup changes. Their evidence is the separate focused run above.
- The validator removed its three disposable sshd containers and stopped its backend. Evidence
  remains under `/tmp/bigbud-p4val5-20261113185018`; temporary files are local evidence, not release
  assets. New retirement changes need appropriately refreshed evidence.

#### Ownership and next gates

- Astra `866f3d02` completed the CLI Proxy three-file slice and the adjacent seven-file slice,
  obtained independent reviews, and explicitly handed them back to runtime owner `b24a845a`
  and sole coordinator `0d1b11d0`. No checks/install jobs remain from those slices.
- Runtime owner retains retirement, retirement reconciliation, registry, activation, local-control
  endpoint/protocol/approval/layer, SSH, launcher, release and shared contract work. At this
  checkpoint it is addressing further reservation/recheck/tombstone review findings; p4val5 must
  not be represented as evidence for subsequent changes. Astra is not editing those files.
- `f47a2dc0` retains local-control server/client and CLI files pending an acknowledged handoff;
  its recorded 37-test result and Windows `owner_unverified` → unavailable/exit-6 fallback do not
  prove Windows ACL security. A current gap/ownership report has been requested.
- `83ae6d42` retains independent SSH acceptance/capacity validation. Windows/Linux packaging
  reconciliation belongs with `a8f4aae9`/the coordinator; no duplicate platform work is started.
  Mobile `001a51f5` owns its plan; expensive server checks are coordinated separately.

| Phase         | Remaining engineering work/evidence                                                                                                             | User or external prerequisite / dependency                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P2            | Reconcile current-source Linux artifact evidence with release workflow acceptance                                                               | Release CI execution/publication remains separately authorized; static test evidence is not a published release                                                        |
| P3            | Retain fresh-host script → adoption → ready acceptance distinct from unit coverage                                                              | Script delivery on bigbud.app/release requires deployment/publication authorization                                                                                    |
| P4            | Runtime review findings, applicable fresh snapshot validation, third-build capacity, Windows native shim/security implementation and acceptance | Deferred: Windows clients dropped for the remote backend (decision 2026-11-27); Windows offering stays disabled; no implicit permission to release                     |
| P5            | Live supported-provider tool acceptance remains missing despite bridge/dispatcher tests                                                         | Authorized vendor runtimes/authentication and disposable approved target; do not label mocks as conformance                                                            |
| P6            | PTY inventory, Detach/Stop, diagnostics, in-run bounds and disconnect/restart tests                                                             | Established decision: no implementation before applicable P4 gate is accepted; not merely a deployment dependency                                                      |
| P7 baseline   | Package/measure existing full backend with private JS runtime, actual externals/native closure and SQLite worker                                | Explicitly allowed in parallel with P1–3 by this plan; **not blocked by P6 or publication**. Reconcile prior experiment ownership/artifacts before running a duplicate |
| P7 production | Remote composition/authority/lifecycle, host-scoped client, selected provisioning, all nine provider rows, update/drain and fault recovery      | Depends on P6 plus baseline/lifecycle proof. Descriptor types alone do not implement authority or handshake serving                                                    |
| P8            | Durable peer dispatch/follow/cancel, scoped peer transport, cross-host recovery                                                                 | Depends on P7 remote ownership/recovery; live multi-host acceptance needs separately authorized infrastructure                                                         |

The minimal descriptor in `packages/contracts/src/server/remoteBackendHandshake.ts` is a
reviewed schema with tests. At this checkpoint no server/web runtime consumers were found;
persistent authority/key lifecycle and handshake projection are not proven. Mobile P3 cannot
advance on descriptor types alone. Next independent feasible work is the P7 **baseline control
experiment**, beginning with a read-only closure/artifact inventory, while retained P4 fixes and
validation continue under their existing owners. No P6 or P7 production gate is bypassed.

#### Baseline inventory started (read-only; not a packaging pass)

- `apps/server/tsdown.config.ts` emits multiple ESM chunks, `NodeSqliteWorker.mjs` and OpenCode
  profile helpers. Declared externals include node-pty, Copilot runtime/SDK, Pi, Playwright and
  Bun-specific packages. `scripts/lib/desktop-artifact/build.runtime.ts` stages a narrower
  desktop external set; that policy must not be assumed to prove a headless dependency closure.
- The current configured node-pty version is 1.1.0. Its local prebuild directory has Darwin and
  Windows artifacts, not Linux. Another cached beta has Linux prebuilds but is not the configured
  dependency and must not be substituted silently. Local Copilot platform artifacts observed
  are Darwin ARM64. Linux closure must therefore be resolved/staged explicitly in a disposable
  location without changing the repository lockfile or copying host-native binaries as proof.
- Available cached Node 24/25 Debian images inspected are ARM64, including
  `node:24.13.1-bookworm` (`sha256:00e9195ebd49985a6da8921f419978d85dfe354589755192dc090425ce4da2f7`).
  An ARM64 exploratory bootstrap is possible; it cannot satisfy the plan's x64 baseline row.
  Obtaining the correct x64 runtime/artifacts is an engineering prerequisite, not deployment
  authorization. No image was pulled and no backend was launched for this inventory.
- A frozen p4val5 source/build snapshot exists, but its backend output alone is not a complete
  Linux archive. Its build is useful provenance, not evidence of Linux SQLite/native/optional
  dependency bootstrap. Preserve the validator snapshot read-only; use a separate disposable
  artifact/state root for any experiment. Do not access live userdata or vendor credentials.
- Next experiment must record exact source/artifact/runtime identities, external closure,
  bootstrap without unselected vendor executables, SQLite worker and native PTY behavior,
  readiness, process-tree idle cost and installed/compressed/staging sizes. It is a control
  measurement only, not remote composition, service/logout survival or provider conformance.

#### Later ownership checkpoint (2026-11-13, after 19:03 UTC)

- The coordinator accepted restart-path socket checks and launch-wrapper boot evidence as the
  next P4 engineering work, conditional on an explicit release of `remoteAgentRuntime.launch.ts`
  and exact consumers/tests. That release has not reached Astra. `remoteAgentRestart.ts` calls
  replacement death/readiness builders and must supply the expected attempt identity; it is not
  implicitly included in a release of the launch builder alone.
- b24's reported turn ended at 19:03:55 UTC with a provider usage-limit message. This is **not an
  ownership handoff or completion evidence**. The coordinator has been notified; retained files
  remain untouched by Astra. No Astra test/typecheck job is running.
- Proposed shared observation extension, awaiting interface agreement: distinguish prior-boot
  death from a numeric exit receipt. A matching attempt/generation, validated recorded/current
  Linux boot IDs that differ, and a free launch lock can prove the old boot is gone. Same-boot
  logind termination with no receipt remains unresolved; missing/malformed boot identity must
  fail safely. Do not synthesize exit status zero or infer death from socket disappearance.
- p4val5 remains historical evidence only. Later retirement-path changes invalidate its use as
  current-path acceptance; a fresh frozen rerun is required after the retained fixes settle.
  Previously accepted Astra slices are not being restarted. P6 remains behind its applicable
  gate; baseline work is read-only inventory while ownership is reconciled.
- Mobile reported its later configured server typecheck passed after legacy-route/retryable-schema
  changes (`/tmp/p4-astra-server-types.log`, exit 0, informational Effect messages). This is peer
  evidence, not an Astra rerun or proof for future restart changes.

#### Astra primary ownership and integration checkpoint (2026-11-13, 19:40 UTC onward)

- The user explicitly transferred b24's remaining remote implementation to Astra; the preceding
  ownership-wait checkpoint is superseded. Independent local-control f47 and platform a8f4
  assignments remain separate pending exact handback. Validator 83ae remains independent.
- Read-only reconciliation found unfinished reference/staging changes. Three reproduced defects
  were fixed: existing-stage descriptor validation, completed restart history pinning a build,
  and tombstone recovery using divergent reference rules. Four focused files/33 tests passed
  before the subsequent liveness integration; this is bounded evidence, not current P4 acceptance.
- Active ownership includes restart/launch/boot evidence, shared supervisor observation,
  retirement/reconcile consumers and focused tests. Initial restart coordinator 8 tests and
  Linux real-socket 6 tests passed. Independent review then found coordinator gaps: stop before
  death observation, lost original epoch on retry, incompatible ready admissions during launch
  replacement, stale cached bindings after authenticated verification, and unbounded request IDs
  used as launch attempts. These findings are being fixed and revalidated; review is not green.
- New tests use parsed registry transitions and a binding that remains cached at the old epoch.
  The latest focused coordinator/retirement run passed 19 tests. A subsequent four-file Linux
  run passed 11, skipped 18 production fixture tests, and failed two probe fixture setup tests
  because their new launch records lacked corresponding build rows. Fixture correction and
  rerun remain pending; skipped production tests are not acceptance evidence.
- Current p4val5 remains historical. Do not request frozen acceptance until coordinator review,
  shared proof consumers and the remaining controller/recovery findings settle. No P6 work,
  release, live-provider validation or baseline execution has been claimed complete. Server
  typecheck has been coordinated with mobile but not yet run for these edits.

#### Astra integration review and frozen acceptance request (2026-11-13, resumed coordinator)

- Coordinator is now `9c0371f2-b16d-44a0-9e52-0f6892f9f1ca`. Astra retains primary remote
  implementation ownership; f47 local-control handback is accepted. Platform work remains
  separate and untouched. The existing independent validator remains `thread:83ae6d42…`.
- Restart completion now finalizes the remote reservation before writing local `ready`.
  Lost remote acknowledgements and failed local completion writes preserve a retryable operation;
  retry verifies the existing replacement without another stop or launch. Durable selected
  binding publication, original epoch, bounded attempt identity and reservation lifetime were
  reviewed together with the service error path.
- Controller reclamation now scopes PID evidence to a machine identity and, on Linux, PID
  namespace. Only a matching scoped owner and PID can use local absence/reuse proof. Legacy,
  foreign, unavailable-scope and unexpected process-probe errors remain unresolved. Consumers'
  dead-owner fixtures use scoped identities; a legacy-owner preservation regression is included.
- Current checks, actually rerun: nine focused files / 66 tests passed (controller, restart,
  restart recovery, owner races, Git action recovery, registry, registry retirement, tombstone
  reconciliation, admission references). Four Docker-backed Linux files / 20 tests passed with
  zero skips (restart/boot evidence, retirement probe, update candidate liveness, exact deletion).
  Explicit formatting/lint and <=400-line checks passed for the 22 integration files plus the
  boot-evidence module (maximum 388 lines). Configured server `bun run --cwd apps/server typecheck`
  passed, log `/tmp/remote-astra-current-types.log`; the first run's readonly test-stub assignment
  error was fixed before this successful rerun. No broad checks ran.
- Independent read-only review is green for completion recovery, controller identity,
  staging/reference/retirement integration and boot proof. It did not rerun checks or approve
  overall P4. Matching launch identity/private valid Linux boot UUID/free lock remain required
  for prior-boot death; same-boot missing receipt remains unknown.
- Fresh frozen t1/t1b/t2/t2b/t3 and capacity acceptance has been requested from the existing
  validator after checks/review. No result is yet claimed; p4val5 remains historical only.
  Runtime source is held stable for that snapshot. Applicable P4 acceptance still gates P6;
  P7 production and P8 dependencies remain unchanged. Isolated P7 baseline is separately
  permitted, not evidence of production readiness. No commit, push, deployment, publication,
  worktree or live-userdata access occurred.

#### Inherited PARTIAL review disposition (before renewed frozen validation)

The preceding frozen request was put on hold when the coordinator supplied these remaining
items. The existing validator was notified; any earlier snapshot is historical if it predates
these changes. Numbering below is limited to the supplied mapping; missing original wording
or an unavailable item #8 is not reconstructed or used as a blocker.

| Inherited item                   | Disposition | Evidence / boundary                                                                                                                                                                                                               |
| -------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #3 cancelled-stage reopening     | MET         | `reserveRemoteAgentStage` reopens cancelled and published history; existing registry-retirement regression passed.                                                                                                                |
| #6 shared reference checks       | MET         | Reservation/recheck/tombstone use the shared predicate, including unfinished restarts and in-flight updates; prior integration review and focused tests green.                                                                    |
| #7 app joins CLI install         | MET         | App uses successful staging evidence even if activation defers or fails; expanded WebSocket tests cover all three activation outcomes without duplicate staging.                                                                  |
| #7 CLI joins app staging         | MET         | Handler returns busy for stage-only work; new test holds a real pending stage and verifies CLI rejection.                                                                                                                         |
| Low: null operation wait         | MET         | Handler returns unknown/expired error for null; app wait guards null before reading state. Handler regression passed.                                                                                                             |
| Low: distinct unreadable status  | FIXED       | Probe distinguishes absent from symlinked, oversized, non-file or unreadable registry; checks parent traversal before absence. Real temporary-directory permission-000 regression passed as uid 501. Approval still fails closed. |
| Low: warning passthrough         | FIXED       | Live activation adapter forwards warning; active and deferred operation messages preserve it. Live-adapter regression passed.                                                                                                     |
| Low: approval reuse per request  | MET         | Request-local promise memoization; regression asserts a single unsaved-host approval read.                                                                                                                                        |
| Low: shorter tool status timeout | FIXED       | Saved-target-only tool handler passes 5 seconds through status to SSH; CLI default remains 15 seconds. Separate 5-second operation follow was already verified.                                                                   |

- Scope: eight files, four production and four tests (`remoteAgentInstall.operation{,.live}.ts`,
  `remoteAgentReadOnlyStatus.ts`, `remoteAgentLocalControl.layer.ts`, live-operation/handler/status
  tests and `wsExecutionTargetVerification.test.ts`). Accepted f47 transport/security behavior
  was not reopened. No new implementation workers or platform edits.
- Six focused files / 37 tests passed; after strengthening the actual pending-stage fixture and
  permission regression, the affected handler 3 tests and status 5 tests passed again. Eight-file
  formatting/lint/length checks passed; one transient unused-import warning revealed the missing
  permission assertion, which was saved and rerun with zero warnings. Independent same-loop
  final review is green. Final configured server typecheck result is recorded at handoff.
- Applicable P4 gate remains OPEN until current frozen SSH/capacity acceptance and platform
  requirements are reconciled. P5 live-provider acceptance, P6 gate, P7 production dependencies,
  P8 dependencies and publication authorization remain unchanged.

Final inherited-item handoff: configured server typecheck passed (exit 0,
`/tmp/remote-astra-inherited-types.log`). Combined 31-source/test-file explicit formatting,
lint and length checks plus plan formatting/diff checks passed. The reviewed-file manifest is
`/tmp/remote-astra-reviewed-source.sha256`, SHA-256
`e5959d83970d34affe19a2a53e308a543e8f7f497927b73ad3e41e4ed72763ec`, against HEAD
`c651c4a5de69209942368c5fd0bea391efca8ee7` plus the working changes. This manifest identifies
only the reviewed integration set, not the full validator build or unrelated working tree.

#### Independent p4val6 acceptance and capacity disposition

- Validator snapshot: 2026-11-13 21:38:22–21:38:24 UTC, HEAD
  `c651c4a5de69209942368c5fd0bea391efca8ee7`, 320 dirty entries, 5862 relevant files,
  digest `0585e6bafc53397301acc30019a833462574134d87e92dcd1c02fb11315d58c0`.
  No drift during the accepted copy; an earlier drifting copy was rejected. Backend build
  exited 0; `dist/bin.mjs` SHA-256
  `02fdb503c9e62b4502e3f1cba4964843247ec2f621ccb2e729b8bf3cfaef7681`.
  Full independent report: `/tmp/bigbud-p4val6-20261113223733/RESULTS.md`.
- PASS: t1/t1b fresh and repeated replace; t2 idle-old-build retirement (one shutdown, one exact
  delete, binary absent, launch proven dead, tombstone without failure, predecessor null);
  t2b no repeat shutdown; t3 terminal retained with cleanup deferred and no shutdown.
- Capacity measured: 0.3.2 current plus idle-running 0.3.1 predecessor blocks 0.3.3. Both install
  and replace return exit 3/capacity-deferred, preserving both processes and never placing a third
  binary. This proves safety, **not forward progress**. C1 remains OPEN: D6 currently orders
  staging/activation before retirement, while capacity forbids live predecessor shutdown.
  Enabling explicit replace to retire a proven-idle predecessor before staging needs a policy
  decision; plain/background behavior must not be changed implicitly. Coordinator notified.
- C2 correction under focused validation: known ready launch with live shutdown forbidden
  defers before creating a retirement attempt, rather than manufacturing failed/uncertain
  evidence. Unknown launch evidence retains conservative handling. This later source change is
  outside p4val6; do not present its snapshot as validation of the correction.
- R3 runtime directory is nonempty (journal, receipt, log and stale socket). Preserving it is
  required by the accepted empty-directory-only cleanup contract; the obsolete binary/version
  directory was removed. Broader runtime-history retention is not authorized by empty pruning.
- The report's `remoteAgentUpdate.prepare.ts` socket-only finding is stale: both snapshot and
  current file hash `cd136dd70c9431efcace3a040ef26dadb9872e3e5fe01b290c40812a5e6a7165` use
  the shared lock/attempt/receipt observer. Correction requested from validator; separate live
  update-path coverage is still not claimed.
- Explicit exclusions: post-snapshot status ancestor-permission fix and test refinements;
  later C2 correction; retry after failed retirement, F3/F4, x64/musl, macOS/Windows hosts,
  launcher and interactive consent. The current 31-file reviewed manifest comparison found only
  status/test deltas before C2, and retirement.ts additionally after C2. Do not erase the valid
  replacement evidence or extend it beyond its exact source and exercised paths.

C2 final evidence: three focused files / 27 tests passed after the review correction; explicit
formatting/lint/diff checks and 299/381-line counts passed; configured server typecheck exited 0
(`/tmp/remote-astra-capacity-label-types.log`). Same-loop independent review green. Updated
reviewed-set manifest `/tmp/remote-astra-capacity-source.sha256` contains 32 files, digest
`36d1a14fe9dffc99c460cab356cdb674286f4fb4cce77bde789e8e1aee2f229c`;
retirement.ts SHA-256 `6e360dbb607758404ddc7f01422b7edd62d9fffc6ef800617374b6129231e8c4`.
C1 policy remains open; C2 does not enable shutdown or unblock third-build capacity.

#### p4val8 delta acceptance and follow-up disposition

- Independent p4val8 completed on the acknowledged 32-file manifest `36d1a14f…` with zero
  copy/post-run drift. Snapshot 2026-11-13 21:48:35–21:49:05 UTC, HEAD `c651c4a5de…`, 320 dirty,
  5862 relevant files, digest
  `c587f81c9259ed20361979f43496f5f9aa2cc4b2fd0d5d2480144e01c143cf29`.
  Backend artifact SHA-256 `e74839e74b11487131087497132f8f77eb268adff86af343523c534cb6811a81`.
  Report: `/tmp/bigbud-p4val8-20261113224835/RESULTS.md`.
- PASS: C2 background/cap1/cap2 retain `retirementReservations: []`; t1/t1b/t2/t2b/t3; fresh-host
  consent without mutation, installed-host approval/status and repeat install. Exact read-only
  probe returns unreadable for all four inaccessible-directory/file fixtures; restored permissions
  restore registry output. This supplies the previously excluded status-parent fixture coverage.
- C1 remains safe-deferred, not progress: both supervisors remain live and no third binary is
  placed. No pre-staging shutdown policy change was made. P4 is not closed by this run.
- S1 OPEN, low diagnostic limitation: for hosts approved only through registry evidence, an
  unreadable registry means approval cannot be established. Status/doctor return not-approved /
  not-checked before their diagnostic branch. Safe consent behavior is preserved, but exposing
  the approval probe's unreadable reason remains a UX follow-up; no extra unapproved probes or
  inferred approval should be introduced to address it.
- O1 FIXED after p4val8: predecessor withdrawal creates a synthetic reserved/capacity update;
  deletion confirmation previously left it indefinitely. Confirmation now removes only its own
  matching id/build/phase/outcome row and preserves tombstone replay evidence and unrelated
  updates. Already-absent replay with an existing tombstone is repaired idempotently. Older rows
  whose tombstones were already pruned are not migrated or edited in live userdata.
- O1 validation: three focused files / 29 tests passed; the final changed registry test file
  passed 15 tests again after a fixture simplification. Two-file formatting/lint/diff/length
  checks pass (237/305 lines); configured server typecheck exited 0, log
  `/tmp/remote-astra-retirement-bookkeeping-types.log`. Same-loop independent review green.
  O1's two files are later than p4val8 and are **not** covered by its live results. No whole
  validation rerun requested. Other unexercised recovery/update/platform gates remain distinct.

S1 superseding disposition: FIXED after explicit follow-up. The approval probe now preserves
`approved` and `unreadable` separately; its existing boolean compatibility wrapper remains.
The handler memoizes evidence once per request. Unsaved hosts with unreadable evidence get
`approved: false` and an unreadable diagnostic in status/doctor without further remote probes;
installation still requires explicit consent. Saved projects keep their existing approval.
The live layer uses this evidence callback; transport/server/client behavior is unchanged.
Five-file scope: approval, handler, live layer, handler tests and read-only-status tests.
Three focused files / 15 tests passed, including thread tool regressions; explicit formatting,
lint, diff and length checks passed (all <=150 lines). Configured server typecheck exited 0
(`/tmp/remote-astra-approval-diagnostic-types.log`); same-loop independent review green.

S1/O1 current reviewed-set identity: `/tmp/remote-astra-s1-o1-source.sha256`, 34 files, SHA-256
`d6f31dbc34fdfa5c7d61d6ba1eecc4355ac7d678ae49f019203c4ae192e87e91`.
These follow-ups remain separate from p4val8's frozen live coverage. A future bounded live
check need exercise only unreadable status/doctor plus consent and retirement update-row
completion/replay; no whole P4 rerun is implied. C1 remains the actual pending user policy
input; no pre-staging shutdown behavior was changed.

#### Legacy O1 on-touch repair and renewed engineering work (2026-11-14)

- Legacy impact was reproduced read-only against p4val8's t2b registry: absent build, zero
  retirement tombstones, yet the orphan synthetic update alone still counts as a reference.
  Simulated subsequent retirement fails with it and succeeds without it.
- Implemented bounded metadata-only repair in `remoteAgentInstall.registry.orphans.ts`:
  exact retire-replace/update generation identity, reserved/capacity phase, confirmed absent
  managed build, no competing selectors/pins/admissions/uncertain launches/stages/restarts/
  updates/retirements or unreleased slot. Remove at most eight rows; preserve ambiguous and
  already-present/deleting builds. No live database migration or remote file deletion.
- Normal update reservation repairs before adding its new update/slot claims in the same CAS;
  direct stage reservation and ordinary history pruning also use the helper. Independent review
  caught and resolved the initial production-order gap. Tests cover that ordering, one revision
  per transition, idempotence, bounds and fourteen protected conditions.
- Five-file scope: new helper/test, registry transitions/admission, update state. Four focused
  files / 55 tests passed; explicit formatting/lint/length checks passed (largest 382 lines).
  Configured server typecheck exited 0 (`/tmp/remote-astra-legacy-orphan-types.log`); same-loop
  independent review green. This repair is later than p4val9 and is not live-covered by it.
- p4val9 remains preliminary until the validator publishes its corrected doctor evidence and
  final report. Snapshot acknowledgement: 34/34 manifest d6f31dbc, 23:38:12–23:38:34 UTC,
  no copy drift, relevant digest prefix 4ada6041. Desktop `.electron-runtime` excluded because
  it is not on the server build path. No full validation rerun was started here.
- Disk-space interruption is resolved (48 GiB available at the latest local read). The isolated
  P7 control baseline is now in progress in `/tmp/bigbud-remote-baseline-20261114`, using frozen
  p4val9 server output and pinned external-package versions. Initial cached-image launch failed
  with image-not-found after cleanup; no bootstrap ran. Fetching Node 24.13.1 ARM64 is a bounded
  exploratory packaging step, not native x64 certification or production P7.
- Phase ledger: P1 documented; P2 source/static evidence remains distinct from release CI;
  P3 adoption code distinct from publication/fresh-host delivery; P4 C1 policy is still pending,
  alongside exact recovery/platform acceptance gaps; P5 live-provider proof pending; P6 remains
  behind applicable P4 gates; isolated P7 baseline proceeds independently, production P7 follows
  P6 and authority/lifecycle work; P8 follows P7. Mobile P3 depends on actual P7 authority and
  handshake serving, not descriptors. No commits, pushes, broad checks, live userdata access,
  desktop capture, worktrees, publication or deployment authorized by this continuation.

#### Final S1/O1 evidence and isolated packaging control (2026-11-14)

- p4val9 final report is now available at
  `/tmp/bigbud-p4val9-20261114003812/RESULTS.md`. The acknowledged 34-file d6f31dbc
  snapshot passes S1 unreadable status/doctor/consent and O1 deletion/replay, including replay
  after backend restart. Corrected unique-label doctor artifacts are in `fixture/s1/`.
  Permissions were restored and verified. Mutation evidence is behavioural (unchanged version,
  layout and restored status), not a byte-for-byte registry comparison. No capacity/C2/platform
  rerun or later legacy-O1 repair coverage is implied.
- Isolated P7 packaging control now boots the frozen p4val9 full server under private Node
  24.13.1 on Linux ARM64. Disposable Docker execution has network disabled, no published ports,
  a read-only package mount and separate fresh state/results mounts; no user credentials or
  live database are mounted. Native node-pty emits the expected output, migrations complete,
  and authenticated `server.getConfig` plus `orchestration.getOrganizationThreadSummaries`
  database queries succeed. An initial probe incorrectly requested the mobile-only snapshot
  route; that harness error was corrected before accepted measurements.
- Final private-runtime-PATH trial: fresh application state readiness 4572 ms, warm state
  4035 ms; sampled server RSS 283056/275068 KiB. Inclusive process-tree RSS matches these
  samples (one process at measurement). These are single samples five seconds after queries,
  during background provider retries, not settled idle/peak memory or cold filesystem-cache
  benchmarks. No active provider sessions or large database were exercised.
- Unpacked package disk allocation: dist 41328 KiB, private runtime 117000 KiB, dependency
  closure 603612 KiB. The closure includes bundled Copilot optional binaries; it is not proof
  of selected-provider-only provisioning. Node/native PTY depend on image-provided glibc,
  libstdc++, libgcc and standard loader libraries; browser binaries were not downloaded.
- Scratch evidence: `/tmp/bigbud-remote-baseline-20261114/results-private-path/results.json`,
  server logs, package lock and `results/provenance.txt`/`closure.txt`. Server SHA-256 remains
  `74f853c30e661326dd7abeedd0e29c065fdd085d66ce661365522c745b8ded5d`.
  The initial harness received an independent read-only review supporting exploratory isolation
  and requiring the measurement caveats above; private Node was then placed first on PATH and
  the focused trial repeated successfully. No repository runtime/source change was needed.
- Remaining baseline engineering: reproducible target packaging, native x64 and OS-floor
  verification, large synthetic DB and 1/4/8-session measurements, provider-runtime closure and
  production comparison after the remote composition exists. This experiment does not satisfy
  P7 lifecycle/authority, mobile handshake serving, provider conformance or production gates.

The baseline history extension uses normal authenticated project commands against scratch state:
2,048 metadata updates with 64 KiB filler each plus one explicit project creation. Read-only
inspection after shutdown confirmed 2,048 `project.meta-updated` events, 134429610 payload-text
bytes and a 138637312-byte SQLite file. Automatic bootstrap also created two projects and one
thread; total events are 2,052. This is artificial metadata history, not a representative chat DB.
Subsequent restarts (not seed-run startup) took 4070/4035 ms, completed authenticated DB queries,
and sampled 283036/280368 KiB server/inclusive RSS. Evidence is in `results-history/` and
`results-seed/database.json` under the scratch root. Updated harness hashes are recorded beside
private-PATH and history results; the original `results/provenance.txt` identifies the earlier
harness revision only. No provider session concurrency, CPU or native x64 claim follows.

An additional offline bootstrap trial omits Copilot and Pi packages entirely from the mounted
package. Only node-pty, playwright/playwright-core, server output and the private Node directory
are mounted. Fresh/warm-state queries and PTY pass (4559/4030 ms; sampled RSS280140/276444 KiB).
This verifies bootstrap tolerance for these missing optional packages, not their live provider
support or every provider closure. Evidence: `results-minimal/results.json`; no vendor auth used.

The unsigned scratch full-backend control archive is 298967929 bytes, SHA-256
`a0c9ba101796bcd2811b624bfa3a98347d4d3770c8a99357e58a08c95f798570`.
It includes server chunks, SQLite worker, private Node, installed dependencies and pinned package
lock; archive listing and required-entry/path checks pass. No signing/publication or production
installer is implied. The same independent reviewer found no remaining issues in the bounded
baseline evidence. Focused plan formatting, local-link and diff checks pass.

#### Windows D2 engineering resumed after explicit platform handback

The platform helper's authoritative correction is `/tmp/remote-platform-handoff.md`: only its
PATH script changes were made, and those remain unverified; it did not supply Linux packaging
or native Windows D1/D2 acceptance. All helper files were explicitly released with no active jobs.
Historical macOS/Linux packaging evidence above is not attributed to that helper.

The former shared Windows implementation still generated a `.cmd`, contradicting the recorded
`.exe` decision. Replaced that path with the standard-library-only `bigbud-cli-launcher` crate;
no new third-party dependency. The shim forwards literal OS arguments to bundled Electron/Node,
sets `ELECTRON_RUN_AS_NODE`, and preserves the child exit code. Its native installer uses an OS
file lock, immutable generations and current/pending publication records. It verifies both
executable and descriptor against owned bytes, retries interrupted publication, and refuses
foreign changes. Retained generations/temporary files and reads are bounded; an inspection
message replaces misleading retry advice when interrupted-file budgets are reached.

Shared installation delegates to the packaged native binary with no shell and a deadline;
marked legacy batch launchers can migrate while foreign PATH commands are preserved. Windows
artifact staging builds the requested architecture and verifies the PE target. The desktop
Windows offering stays disabled; no installer/Settings gate is enabled by this source work.
Native-host argv, NSIS/PATH and packaged invocation acceptance remains required.

Validation: eight Rust tests; focused shared launcher files 11 tests initially, then the affected
Windows wrapper 6 tests after the additional diagnostic regression; packaging-plan 1 test and
desktop gate 3 tests. Configured shared/scripts/desktop typechecks pass (logs
`/tmp/remote-astra-d2-*-types-final.log`); crate-scoped Clippy, formatting and Windows x64
`cargo check` pass. Explicit TS formatting/lint/diff and source/test length checks pass (largest
260 lines). One stalled shared Vitest process was terminated before its passing retry; no
concurrent duplicate run remained. Same-loop review found and resolved lock recovery, split
publication, descriptor ownership, retention and diagnostic findings; final bounded review green.

This is D2 local engineering evidence, not Windows execution acceptance, D1 pipe/ACL acceptance,
release readiness or a completed P4 gate. D1 still needs account-only pipe transport without a
new disk credential and native ownership verification for the lock/endpoint, plus real Windows
proof. Existing native private-file/ACL primitives in `inspect_local` merit reuse; the provisional
random pipe/token implementation must not be described as satisfying the original D1 contract.

#### Windows D1 account-only native transport (2026-11-14, bounded engineering review)

The Windows production branch now uses `--local-control-server` / `--local-control-client`
from the existing native agent. It never enters the provisional Node pipe/disk-token branch;
that branch remains a non-Windows test seam. The endpoint contains only a random pipe name,
helper PID/creation identity and a public backend generation digest. It contains no new disk
credential, and excludes the existing backend shutdown control secret/port.

- The pipe has an explicit current-account-only DACL, first-instance ownership and remote-client
  rejection. The client requests identification-only security QoS, verifies the connected server
  account/PID/creation time and rereads the private endpoint before transmitting.
- Native private-file primitives verify the backend lock and endpoint through retained handles.
  A bounded raw-lock fingerprint is passed only over owned stdio, never persisted as authority.
  The helper pins the exact backend lock against deletion/write replacement for its lifetime,
  refusing a delayed helper for a successor backend. Requested write access with deny-write
  sharing admits one helper without a byte-range lock that would obstruct ordinary readers.
  Existing endpoints require positive prior-owner death evidence; cleanup matches exact file
  identity and content, including early-failure scope cleanup.
- Native operation buffers survive cancellation until OVERLAPPED completion is settled. Pipe
  frames are 64 KiB, concurrency is 16, admission is five seconds and replies are bounded.
  The TypeScript owner continuously drains helper output, bounds queued input and waits for
  confirmed child close after graceful EOF/owned-helper kill watchdog. An error alone is not
  exit proof. The existing server layer lifetime closes control before releasing backend.lock.
- Accepted backend operations survive client/helper transport loss. Lost replies retain the
  bounded retry of the same operation ID; they do not redispatch install. Preflight capability
  or unverified backend identity remains unavailable. Unix behavior remains intact, including
  the existing 512 KiB reply case within a new 1 MiB client accumulation bound.
- Generic native inspection was extracted from the provider-specific wrapper; compatibility
  re-exports preserve its callers. Initial extraction tests passed 10 tests with one existing
  native-packaging prerequisite skip. No skipped test is counted as native execution evidence.

Validation: four focused local-control files passed 26 tests, then three affected Windows
bridge/retry files passed 10 tests after review corrections. Native protocol tests passed 2;
crate-scoped host Clippy passes with `-D warnings`; Windows x64 all-targets cross-check passes
with existing unused-code/import warnings (21 library / 31 test warnings), not a warning-free
Windows Clippy claim. Two real-pipe Windows tests were authored and cross-checked but cannot be
counted as executed on this macOS host. Final configured server types pass at
`/tmp/remote-astra-d1-server-types-reviewed.log`; explicit twelve-file TS formatting/lint,
focused Rust formatting and authored source/test length checks pass. Same bounded reviewer
found and resolved endpoint/lease/cleanup, retry and process-settlement issues; final review green.

One conservative non-Unix `PtyHandle.launch_outcome` accessor was needed to compile existing
unconditional callers; it returns unconfirmed evidence and does not enable PTYs. This file was
clean against HEAD, correcting the earlier dirty-file attribution. The separate terminal continuation `169e7657-5910-46bd-adfd-f6fb866a1051` explicitly
released this exact accessor with no active jobs; no broader PTY change was made.

**Gate remains open:** Windows native ACL/other-account rejection, sharing/cancellation,
backend restart and packaged CLI/NSIS/PATH acceptance need a real Windows host. Settings remains
Windows-disabled. Cross-compilation, mocked transport tests and this bounded review do not close
P4 or substitute for native acceptance. C1 policy remains pending; no pre-stage retirement
behavior changed. P5 live-provider proof, P6's applicable installation gate, P7 production
lifecycle/authority dependencies and P8 remain open. The isolated P7 control baseline above is
independent and is not withheld behind publication.

#### Recovery evidence follow-up and coordinator continuity (2026-11-14)

Coordinator `9c0371f2-b16d-44a0-9e52-0f6892f9f1ca` was replaced by
`8cceca76-f077-41ca-bde2-b9363e3dd0fa`; the remote implementer, mobile implementer and independent
validator are unchanged. The terminal continuation explicitly released the minimal conservative
non-Unix accessor. No new implementation fleet or ownership expansion was introduced.

Two focused recorded-registry tests pass using the actual p4val8 post-tombstone orphan fixture
(JSON-content-identical, formatter whitespace differs). They prove repair before re-stage and
history pruning, preservation of the unrelated checking update, and refusal to repair an already
present build. One additional Unix test passes for rejection above the 1 MiB response cap.
Same bounded reviewer approved these evidence additions without reopening accepted production
slices. These are offline regression results, not a later live-host claim.

The existing validator's remaining proposal is `/tmp/bigbud-p4val-NEXT-SCOPE.md`: R2 retry after
failed/uncertain retirement, F4 unknown/changed host-key diagnostics, and L1/L2 legacy orphan
on-touch repair/protection only. R2 must inject uncertain exit observation after accepted
shutdown; a DELETE failure is post-tombstone recovery and cannot establish the failed-reservation
case. F3 consent/no-mutation already passed and has no relevant consent-path delta. No duplicate
whole p4val8/p4val9 run or C1 policy change is implied by this next bounded validation.

Final evidence typecheck passed (`/tmp/remote-astra-p4-evidence-types.log`), focused formatting,
lint, length and diff checks passed; no additional production change followed the bounded review.
The recovery-run manifest is `/tmp/remote-astra-p4-recovery-source.sha256`, 69 entries, SHA-256
`f00f12fb5f5eb64145bf2ec02ebd50a35bba3a6e321b611639ee89e38372feaa`. The existing validator was
asked to take one frozen copy and run only R2/F4/L1/L2. Results are pending; no live pass is claimed.

Current phase disposition (recorded evidence, not a claim of a fresh whole-plan rerun):

| Phase               | Local engineering / verified evidence                                                                                      | Remaining prerequisite or work                                                                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1                  | Previously recorded diagnostic/preflight implementation and focused evidence                                               | Preserve accepted evidence; no newly identified P1 defect                                                                                                                                                |
| P2                  | Static-target selection/build and historical Linux packaging evidence recorded                                             | Required release CI/target acceptance must match the shipping artifact; publication needs approval                                                                                                       |
| P3                  | Trusted adoption/inbox transaction implemented with scoped evidence                                                        | Published version-pinned script/release delivery and corresponding fresh-host acceptance remain distinct                                                                                                 |
| P4                  | CLI/shared operation, replacement/recovery, macOS/Linux launcher proof; D1/D2 Windows engineering now bounded-review green | R2/F4/legacy recovery run pending; actual C1 policy decision. Real Windows ACL/process/packaged-launcher/NSIS/PATH proof: Deferred: Windows clients dropped for the remote backend (decision 2026-11-27) |
| P5                  | Capability and bridge wiring verified, including CLI Proxy                                                                 | Live supported-provider acceptance needs authorized runtimes/authentication/disposable targets; mocks do not close it                                                                                    |
| P6                  | Prior partial reconnect/replay/log work recorded                                                                           | Applicable P4 gate remains required before inventory/Detach vs Stop/diagnostics/in-run bounds and cross-client live tests proceed                                                                        |
| P7 isolated control | Private-runtime ARM64 full/minimal backend controls and synthetic-history baseline recorded above                          | Native x64/OS-floor and representative workload measurements remain unproven; no production readiness inference                                                                                          |
| P7 production       | Descriptor schema only; production authority/serving not represented as implemented                                        | Depends on P6; composition/lifecycle, backend-scoped client, provisioning, all nine provider rows and recovery remain implementation work                                                                |
| P8                  | No completion claim                                                                                                        | Depends on P7; peer authority, durable dispatch/follow/cancellation and cross-host fault acceptance remain implementation work                                                                           |

Mobile P3 still depends on actual P7 authority/lifecycle and served handshake projection. The
coordinator retains both-plan sequencing; later phases are engineering work behind explicit
dependencies, not all categorized as external blockers. No commit, push, publication, deployment,
whole-suite validation or native Windows execution was performed by this checkpoint.

p4val10 snapshot acknowledged at 00:56:33–00:56:43Z, HEAD `c651c4a5de`, 354 dirty entries,
5,892 relevant files, digest `45756938ff9662b159b01e77f320e94f91d72ed0825646e082ebdf5f14753a3b`.
All 69 owner-manifest entries match; no drift during copy. Source hold released after this ACK.
The pinned server build is `12f1480122c4f05df53190a5ad11ac6307959754bda4ee3ca859fcf0b7ca2452`.
Evidence is `/tmp/bigbud-p4val10-20261114015633/ACK.txt`; live recovery results remain pending.
The snapshot also contains later mobile scope and Windows source changes; the Linux recovery
run cannot establish their platform/product acceptance. Both orchestration queues were full,
so the validator durably recorded its acknowledgement instead of treating undelivered messages
as an ownership or readiness change.

#### F4 host-trust diagnosis found by p4val10 (2026-11-14)

Pinned p4val10 exposed two actual F4 defects: an unknown-host install operation copied the raw
trust-challenge JSON into its message; status/doctor converted host-trust failure into generic
unreadable approval evidence and success. A six-file bounded fix now classifies the existing
unknown/changed-host errors into fixed actionable messages, without auto-trusting or granting
approval. Unsaved-host approval remains false; host-trust failures return an unavailable error
rather than permission-style unreadable status. Ordinary inaccessible registries retain S1's
unreadable diagnostic and consent-required behavior.

The same reviewer found the saved-host doctor's second-connection path could still leak raw
challenge JSON after a successful platform probe. A focused doctor helper now propagates
classified trust failures through the sanitized error boundary and bounds other diagnostics.
That path has its own regression. The initial SSH verification/challenge flow is unchanged.

Four focused files pass 23 tests; six source/test files pass formatting, lint, length and diff
checks. Initial types found TS2339 on the optional evidence field; the explicit evidence return
type corrected it, and the final configured server check passes at
`/tmp/remote-astra-f4-types-reviewed.log`. Same-loop bounded review is green. Manifest
`/tmp/remote-astra-f4-source.sha256` has six entries, SHA-256
`e656aef0cd266230b01ad658db3f98635f318a61ac3cc70878389101b33ada97`.
The independent validator was asked to finish its pinned R2/L1/L2 work, then run only the F4
delta on a separately identified build. That later live result is pending; p4val10 cannot certify
these six later files. No repeated capacity/C2/S1 or whole-suite run was requested.

p4val10 final report (`/tmp/bigbud-p4val10-20261114015633/RESULTS.md`) now records:

- **R2 PASS:** exactly one injected uncertain observation after a real accepted shutdown. First
  replace retained bytes with failed/uncertain reservation; retry performed no second shutdown,
  one exact delete, proven-dead launch and tombstone without failure; replay performed neither
  shutdown nor delete and pruned the tombstone.
- **L1 live repair PASS, limited:** a genuine orphan generated by the unchanged p4val8 build was
  removed during direct re-stage; no shutdown/delete occurred. Production update-reservation
  and history-pruning entry points remain offline-covered only. Follow-on retirement after
  re-staging the old version was not reachable live because the CLI correctly kept the newer
  active build rather than downgrading; that leg remains offline-covered only.
- **L2 protected case PASS:** an old build already present/pending retained its orphan row and
  binary through latest replace and pinned stage touch; no deletion occurred. This demonstrates
  safe retention, not instrumentation proving the exact helper branch ran.
- **F4 failed on that frozen source**, with safety passing: all twelve host-trust scenarios left
  fixture known_hosts, registry and control directory unchanged, and no remote command executed.
  The separate reviewed six-file fix above is therefore not retroactively included in p4val10.
- The validator noted an older pinned stage can remain pending while the newer build stays
  current. No downgrade/capacity policy change was inferred from that observation. C1 is open.

The validator removed only its disposable p4val10 containers and verified the user's ~/.ssh
unchanged. Windows D1/D2, capacity/C2/S1/F3 and whole-platform acceptance were not rerun.

p4val11 F4-only result is **PASS in all twelve cases**:
`/tmp/bigbud-p4val11-20261114020601/RESULTS.md`. Its preserved p4val10 base plus exactly the
six-file manifest was captured at 01:06:01–01:06:06Z; relevant digest
`49be33c051d1f6b9f604a77a9f91f3b246261db9c9dd18cec1cf01a4bebc05f4` (5,894 files), build
`3232af27ad2f18e6552f2eb28f972951bc92b3a307b9be429b8317fa4cd76188`, six of six entries matched.
Unknown/changed host-key status, doctor and install have readable plain/JSON failures and exit 4;
no raw challenge JSON, no approval, no host acceptance and no remote mutation. Restoring the key
restores approved/installed status. The user's ~/.ssh and fixture registry/control/known_hosts
were verified unchanged. Generic status/doctor error code `unavailable` and plain errors on
stdout remain existing low-level presentation limitations, not failed trust or consent checks.
No capacity, Windows or whole-P4 acceptance is inferred. Source hold is released after this
pinned completed run; the independent validator is idle.

#### Isolated control CPU measurement (2026-11-14)

A further offline run of the same pinned ARM64/private-Node full backend used fresh scratch
state and a read-only package mount, no network or published port, and no real user data.
`/tmp/bigbud-remote-baseline-20261114/results-cpu/results.json` records fresh/warm readiness
4,081/4,047 ms, backend RSS 279,988/278,672 KiB, one backend-tree process, successful authenticated
DB queries and PTY output. Two 10-second cgroup CPU windows beginning 15 seconds after the DB
query consumed 187,305/98,422 microseconds, or 1.87%/0.98% of one core. This is the **entire
isolated container including the measurement harness**, without provider sessions or active
clients; it is not a settled-idle, peak-load, native-x64 or production footprint guarantee.
The corresponding artifact/harness/results hashes are in `results-cpu/provenance.txt`.
The container exited successfully and was removed; no baseline jobs remain active.

#### Legacy OpenCode selection prerequisite (2026-11-14)

The separately permitted pre-P7 cleanup now defines nine selectable provider kinds while
retaining all ten historical decode IDs. Web fallback selection uses the selectable list;
legacy OpenCode remote-provider and remote-workspace capability claims are unsupported.
Existing v2 preview/readiness restrictions and stored-session identity remain unchanged.

The consumer audit retains the historical manager: text-generation/title helpers and the
managed-server probe still reference its service. Existing runtime admission and manager
acquisition reject new legacy sessions. Removing that implementation without reconciling
those consumers would be a separate change; no automatic v2 migration is introduced.
Audit: `/tmp/remote-astra-legacy-provider-audit.md`.

Six source/test files pass explicit formatting, lint, diff and 400-line checks. Focused
contracts/server/web tests pass 3/20/9 respectively. Configured contracts and server types
are clean; the initial web check caught an unexported extensionless subpath. Correcting the
import to the existing `.ts` wildcard export resolved it; final web types exit 0 at
`/tmp/remote-astra-provider-web-types-final.log`. The bounded independent review is green.
This is selection/capability cleanup, not remote provider conformance or P7 production.

Current dependency boundary remains: C1 capacity policy awaits an actual user decision;
Windows D1/D2 native execution and packaged launch acceptance need a Windows host;
P2 release CI and P3 published fresh-host delivery need authorized release evidence;
P5 needs authorized live provider runtimes. P6 remains behind the applicable P4 gate.
Production P7 authority, handshake serving, lifecycle and provider execution, and P8 peer
orchestration remain engineering work behind their stated dependencies. Mobile P3 has no
runtime integration handoff yet. No publication, commit, push or broad checks were performed.

#### Isolated Debian 11 native dependency floor (2026-11-14)

The existing ARM64 control package failed its Debian 11 PTY check: the Bookworm-built
node-pty addon required GLIBC_2.34. The private Node 24.13.1 runtime itself started.
A copied node-pty 1.1.0 addon rebuilt offline with the pinned Node Bullseye builder
resolved this failure. The original package/archive is unchanged; the corrected addon
was mounted read-only over it for the experiment. No production packaging change is claimed.

The same isolated harness then passed PTY output, authenticated server config and database
queries with fresh/warm readiness 4,068/4,043 ms, RSS 283,668/282,124 KiB and one backend
process. The Debian 11 container had no network, ports, credentials or real user state.
Both builder and test container exited 0 and were removed. Evidence, initial failure and
artifact/image hashes: `/tmp/bigbud-remote-baseline-20261114/results-debian11/`.
This establishes an ARM64 older-floor build approach, not shipping archive acceptance,
native x64, provider workload coverage or P7 production readiness.

#### Combined recovery live acceptance (2026-11-14)

The original 31-file p4val12 run exposed F-STUCK (failed-stage publication retained
failure metadata) and F-U2 (lost launch acknowledgement reported definite failure).
Both are resolved within the independently reviewed and live-validated five-file delta.
Manifest `57ffcb2e6abef88401e501c5b8aeb2896748cce507bd2b4cf7c49394863e1d20`
was overlaid exactly onto the original snapshot; the separate build is `a67fe7e2`.
Evidence: `/tmp/bigbud-p4val12-u1u2i1-20261114130921/RESULTS.md` and
`/tmp/bigbud-remote-review-p4val12-u2-i1.md`.

Preserved G/C/M recovered active with published stages, no failure metadata, binary
present, no uploads and no shutdown/deletion. Repeated recovery was idempotent.
U2 now reports uncertain/exit 5 and retry adopts the same supervisor without a duplicate
launch. Fresh U1/I1/I3 refusal/retry flows are supplementary evidence; inbox adoption
performed no upload and the symlink target remained untouched. E's earlier U1-only pass
belongs to its separate build `d15f882e`; E was not contacted in the combined run.
Original failures and pre-retry evidence remain preserved. Backends are stopped, fresh
hosts removed, C/E/G/M retained, and user SSH configuration unchanged.

The corrected regression and final configured server typecheck passed (observed exit 0);
the initial test-adapter TS2322 failure remains recorded. The server check slot is released.
No duplicate validation is required. The earlier p4val11 setup-incident restoration used a
corroborated byte boundary, not proof against an original log hash.

This closes those two live defects, not full P4. C1 still awaits the actual user decision;
conservative stage-first/deferred behavior remains. Applicable P4 acceptance still gates
remote P6, which gates production P7; mobile P3 has no production runtime handoff.
Native Windows acceptance, shipping-target/release evidence, published fresh-host delivery
and authorized live-provider conformance remain separate prerequisites. Remaining low
presentation observations are nonblocking and are not reopened by this acceptance.

The next independent preparation is a read-only optional-component contract inventory:
existing signed artifact helpers describe the Rust agent, and install registry CAS does
not provide a gateway/assets/TS-runtime compatibility or rollback API. Mobile may prepare
that inventory/design within its ownership; shared artifact/trust/CAS edits remain remote
owned. This preparation does not authorize production mobile P6 integration. The isolated
P7 baseline remains independently permitted, but existing ARM64/older-floor results must
be reused and native x64/workload prerequisites reconciled before another experiment.

#### Successor ownership and applicable P4 gate (2026-11-14)

Sole coordinator is `fe67c97e`; implementation successor is `2b18444a`. Prior owner
`866f3d02` completed handoff with no jobs or source holds. The successor owns this plan
and the existing current report/backup. Historical evidence above remains intact.

**C1 remains pending; applicable P4 is not yet accepted and P6 implementation has not
started.** The reviewer's current gate interpretation in
`/tmp/bigbud-remote-review-cycle2.md` identifies no further unresolved common
source/live correctness defect beyond C1. Accepted31 plus latest5 comprise 35 unique
latest-per-file entries; the successor verified all 35 hashes against the current tree.

If C1 retains stage-first/deferred behavior, record the actual decision against existing
p4val6/p4val8 safe-deferral evidence. The coordinator can then record explicit macOS/Linux
applicable-P4 acceptance and the P6 scope, citing historical packaged-launcher proof,
accepted common fixes/checks, and scoped live recovery evidence including build `a67fe7e2`.
No new suite or routine permission step is required merely to record that acceptance.
If C1 changes the policy, complete its bounded implementation, review and relevant live
delta acceptance first; plain/background behavior must not change implicitly.

Validator report section 10 lists possible coverage, not additional mandatory P4 reruns.
Windows remains disabled/incomplete; release CI, published delivery and live-provider
obligations stay separately recorded. P6 still gates production P7, which gates P8.

Read-only P6 preparation confirms existing durable attach-only recovery, shutdown detach,
64-PTY admission and 4 MiB replay bounds. Remaining slices are paginated live inventory,
restart discovery, explicit Detach/Stop, diagnostics, continuous bounds and fault acceptance.
Rust supervisor/PTY/session ownership is released; exact server/web terminal and shared
protocol/persistence assignments remain required before edits. The 16-file mobile desktop
and 11-file mobile P5 reservations are excluded. Detailed conditional disposition and file
candidates remain in `/tmp/bigbud-remote-current-report.md`; no redundant tracker is added.

#### Packaging successor local preparation (2026-11-14)

Packaging owner `d61` reports a three-file P2 preparation increment:
`scripts/verify-remote-agent-release-assets.ts`,
`scripts/build-remote-agent-release-manifest.test.ts`, and
`.github/workflows/release-remote-agent-build.yml`. Duplicate packaged targets,
unknown manifest targets and unknown install-source targets now reject. The reusable
workflow adds final stripped ELF/identity/hash checks and labels ARM64 execution as QEMU.
The builder, source and shared `release.yml` are unchanged by this increment.

Worker-reported validation: 11 focused tests pass; explicit formatting/lint/400-line and
diff checks pass (largest file 273 lines); configured scripts typecheck exits 0 with
existing TS44 advisories; YAML/bash syntax and nine exact identity-parser cases pass.
Ledger owner independently checked current SHA-256 prefixes: verifier `0ce9dba3`,
test `243ac57f`, workflow `026a062a`, matching the handoff. No tests were rerun here.
These are local preparation results, not release CI, native execution or publication proof.

For the independent P7 control preparation, the worker reports matching existing baseline
hashes: server `74f853c3`, worker `d777cd83`, lock `5b3f5645`, Bullseye PTY `caf60855`.
The original 298,967,929-byte archive still contains the Bookworm addon requiring
GLIBC_2.34; the Debian 11 pass used only a read-only addon override. All discovered local,
Docker and cached Node/Bullseye/Debian environments are ARM64; no native x64 is established.
The synthetic 134 MB metadata history and idle CPU observations remain separate from
representative chat/load acceptance.

Next packaging work requires explicit experimental-recipe ownership, immutable source/lock/
private Node and floor-built native dependencies, no runtime install scripts, safe deterministic
archives with entry/digest checks, and fresh-extraction testing. Authorized protocol/SDK/ACP
workloads at 1/4/8 sessions and native x64 remain prerequisites for those measurement claims.
The worker performed no baseline rerun, copy, container, build, server typecheck or Cargo run
for this inventory. No production P7 implementation or acceptance is implied.

Packaging freeze: `/tmp/bigbud-remote-release-verification-20261114.md` records
the three reproduced failures before correction and 11 passing tests afterward.
Exact three-path manifest `/tmp/bigbud-remote-release-verification-20261114.sha256`
has SHA-256 `98b1d6ce7d15ab728b6c439835ea8ae3b482a46726866e1a6aa4641b65e2d8af`;
ledger owner verified its digest and all three current files. Packaging owner holds those
bytes unchanged pending the existing reviewer's bounded assessment; no jobs remain active.
This freeze preserves inherited dirty changes and does not claim authorship of the entire
diff. GNU+musl transition policy remains unchanged. CI/native/shipping acceptance,
publication and production P7 authority are not supplied by this handoff.

The existing reviewer subsequently **accepted this three-file source/evidence slice with
no blocking finding** in `/tmp/bigbud-remote-review-p2-shipping-verification-20261114.md`.
Manifest `98b1d6ce` matched 3/3 at reviewer entry/conclusion and worker receipt; frozen
source remains unchanged and no jobs are active. This supersedes the pending-review
status above. GREEN11, configured scripts exit 0 and focused checks remain attributed
to the worker; the reviewer did not rerun them. Actual CI/native/shipping/publication
evidence remains outstanding. GNU+musl policy and C1/P4/P6/production-P7 gates are unchanged.

#### Corrected full-backend control archive assembled (2026-11-14)

The independently permitted P7 control recipe now addresses the concrete archive gap:
the Bullseye-built PTY addon is included in a new archive, rather than mounted over the
incompatible original. Packaging handoff and detailed provenance remain in
`/tmp/bigbud-remote-release-verification-20261114.md`, section “P7 experimental corrected
archive”. Its five-file manifest at
`/tmp/bigbud-remote-control-20261114-assembly1/source.sha256` has digest
`03d5d12eff41c9461183064f4a21d32ba19a92f40f3df4b1ad81cc84028c0cd1`;
ledger owner verified that digest and all five current source files. Bounded review by
the existing reviewer is requested, not yet accepted; the packaging owner holds source.

Worker reports 19 focused fixture tests passing, configured scripts typecheck exit 0
with existing TS44 advisories, and explicit formatting/lint/400-line/diff checks passing.
Actual local assembly produced a 296,082,943-byte archive, SHA-256
`b308f5af66644db9d01cb575354d972b71e0e9fe884675f2618156d32c8f3a5a`.
Fresh macOS extraction verified hashes, modes and internal links for 18,754 entries
containing 719,018,434 regular-file bytes. Worker records 35/35 protected baseline
archive/addon/evidence files unchanged. These results are attributed, not rerun here.

No Linux runtime or provider execution occurred in this increment. Proposed next proof
belongs to the existing validator after recipe checks/review: the corrected archive alone,
fresh extraction, and one isolated Debian 11 ARM64 bootstrap/PTY/authenticated DB smoke,
without an addon override or original baseline dependency mount. History/CPU/load suites
need not repeat for this gap. Native x64, provider workloads, service lifecycle, shipping
and production authority remain unproven; no production P7 or mobile integration follows.
The original baseline is preserved; C1/P4/P6 gates remain unchanged.

Validator section 11 supersedes the preceding fresh-only proposal: statically check
every Linux ARM64 `.node` addon in the corrected archive for GLIBC requirements no
higher than 2.31 and verify the PTY `caf60855` identity, then run **fresh and warm**
Debian 11 authenticated DB/SQLite-worker/PTY echo-and-exit-0 smoke checks without
overrides. Candidate remains archive `b308f5af` under the unique assembly1 artifact
directory. Validator uses new owned scratch, network disabled, no ports or credentials,
with an under-3-GiB budget and original baseline/evidence hashes preserved. This scope
is recorded in the existing packaging report amendment; execution remains on hold for
source review and coordinator release. Local extraction remains mechanics proof only.

The existing reviewer subsequently **accepted the five-file offline recipe and recorded
local assembly/extraction evidence with no blocking finding** in
`/tmp/bigbud-remote-review-p7-control-assembly1.md`. Source manifest `03d5d12e` matched
5/5 at reviewer entry/conclusion and worker receipt; source and artifact are unchanged.
This supersedes the pending-review status, clearing that prerequisite for the existing
validator's separately coordinator-authorized section 11 static-addon and fresh/warm
Debian 11 experiment without overrides. Linux results remain pending. Worker checks and
artifact measurements are attributed; the reviewer did not rebuild or rerun them.
P2, C1/P6, production P7, mobile and shipping acceptance boundaries remain unchanged.

#### Corrected control archive source and live acceptance (2026-11-14)

The isolated CONTROL increment is now **source-reviewed and live PASS**, superseding
the pending Linux/HOLD entries above. Source acceptance is
`/tmp/bigbud-remote-review-p7-control-assembly1.md` (five paths, manifest `03d5d12e`).
Validator evidence is `/tmp/bigbud-p7ctl-20261114141012/RESULTS.md` and section 13 of
`/tmp/bigbud-remote-validation-current-report.md`; no evidence was rerun by the ledger owner.

Archive `b308f5af` is 296,082,943 bytes. Static checks find no Linux ARM64 addon GLIBC
requirement above 2.28. Fresh network-disabled Debian 11 extraction verifies all
18,754 entries with zero mismatches or extras. Its own PTY addon `caf60855` echoes and
exits 0 without overrides or an original dependency mount. With private Node first on
PATH, fresh/warm startup takes 4,092/4,034 ms and authenticated DB queries succeed;
the SQLite worker is present. Harness/container exits are 0, teardown is clean, protected
baseline hashes are unchanged for 38/38 files, and the run footprint is 762 MB.

Low limitation: the Pi TUI Linux ARM64 X11 addon requires `libxcb.so.1`, absent from the
minimal image; this smoke did not load it. No Pi or other provider acceptance follows.
Native x64, representative loads, service lifecycle, license review, shipping and production
P7 remain unproven. P2's three-file acceptance is separate. C1 still awaits a user decision;
conditional terminal/protocol/persistence ownership is prepared, but P6 edits remain gated.

The packaging owner confirms archive `b308f5af`, provenance `7336ee8a` and source
`03d5d12e` unchanged. This corrected-control gap is closed; its source hold is released
for future authorized work while accepted bytes remain preserved. No required source
fix remains identified in the assigned slice. The Pi X11 dependency remains an optional
provider prerequisite, not a bootstrap regression or a passing Pi conformance row.

Remaining work is distinguished by its actual prerequisite:

- **Independent preparation:** existing owners can continue read-only optional-component
  compatibility/rollback design, provider recipe/auth/closure inventories, and analysis of
  the Pi X11 dependency's headless reachability and licensing/provenance gaps. Any resulting
  source increment needs an exact assignment; no additional defect or rerun is presumed.
- **Dependency-gated engineering:** P6 inventory/discovery, Detach/Stop, diagnostics and
  continuous bounds follow applicable P4 acceptance. Production P7 authority/composition,
  lifecycle, transport, provisioning, updates and recovery follow P6; P8 peer orchestration
  follows production P7. These remain implementation work, not merely external validation.
- **User decision:** C1 alone is the unresolved capacity policy. Keeping stage-first permits
  scoped P4 acceptance using existing evidence; changing it requires bounded new engineering
  and acceptance first. No additional routine permission step is invented.
- **Environment/access or release authority:** Windows native and native-x64 proof need
  suitable hosts; real provider/load acceptance needs authorized runtimes/authentication and
  disposable targets. Release CI/exact shipping artifacts, published-script delivery and
  signing/publication need their applicable authority and evidence. Existing ARM64 control
  results do not satisfy those rows, and broad checks/commits/pushes remain separately gated.

#### C1 decision and applicable P4 accepted; P6 implementation starts (2026-11-14)

Actual user decision: “Choose the safe deferral policy for C1, then continue with P6.”
C1 is closed in favor of existing conservative stage-first/defer-when-full behavior.
No pre-staging retirement or change to plain/background behavior is authorized.

Sole coordinator `fe67c97e` explicitly accepts the macOS/Linux applicable P4 prerequisite
for P6 implementation on Linux remote hosts: historical packaged macOS/Linux launcher
proof; accepted31 plus latest5 source/check evidence; scoped p4val6/8 safe deferral,
retirement/consent/trust/recovery evidence; and combined `a67fe7e2` live recovery.
No newly identified common correctness defect remains. This supersedes pending C1/P4
entries above. Windows stays disabled/incomplete, with no fresh current-package,
native Windows or publication claim. This authorizes P6, not production P7.

The existing five-slice P6 plan now proceeds: capability-gated paginated PTY inventory;
backend-restart discovery with attach-only recovery; explicit Detach/Stop; read-only
diagnostics; continuous bounds and fault acceptance. All assigned Rust/protocol/server/
web-terminal/persistence paths are active; external hook/store paths need exact assignment.
Preserve mobile reservations and other dirty work. No Cargo manifest/dependency change.
Checks remain focused; server types/Cargo/heavy jobs are coordinated with the sole chief.
Existing reviewer and validator are reused through that coordinator; no accepted suite repeats.

P6 inventory slice is implemented pending bounded review/live integration. Exact20 source
manifest `/tmp/bigbud-p6-inventory-source.sha256` (93e7f8a4) records protocol1.6,
capability refusal, max100/page under64-session admission, epoch/membership checks and
uncertain-launch entries. Focused checks and corrected compatibility-fixture outcomes
are recorded in the authoritative current report. This is not P6 completion. Durable
owner discovery/attach-only recovery, explicit per-PTY Detach/Stop, diagnostics,
continuous bounds and fault acceptance remain active work.

### P6 continuation — inventory review closure and active integration (2026-11-14)

R1 release-identity correction and R2 acquisition cancellation are accepted by the existing reviewer (`/tmp/bigbud-remote-review-p6-inventory.md`), with separate exact manifests7bde2f5d and64485779. This closes the first inventory slice findings; it does not accept full P6. Durable-owner discovery, attach-only resource fencing, explicit Detach/Stop RPC/UI, no-start diagnostics and continuous client bounds are being integrated under the chief's exact path assignments. Final discovery server types exited0; incremental focused results and failures are retained in the current report. Additional Rust live/reaped inventory coverage and Detach schema/dispatch await the logging worker's coordinated Cargo-window release. Existing validator section14 remains the distinct fault-acceptance proposal, not executed proof. ProductionP7 remains gated on P6 acceptance.

### P6 integration review packet (2026-11-14)

The75-path integration manifest `/tmp/bigbud-p6-integration-source.sha256` (`fe7066cfadb936ddecf6ed5267b76a2aee50fd9ac0e1744187694dfd2aebba66`) is frozen for the sole existing reviewer. Durable backend-restart discovery and attach-only identity fencing, acknowledged connection-scoped Detach, confirmed Stop, no-start diagnostic inventory, continuous client acknowledgement/resize bounds and bounded recovery/manual retry are implemented. Configured server/web/contracts types pass; focused Rust real-process and TypeScript/browser evidence plus initial failures/corrections are recorded in the existing current report. These are source/local checks, not P6 live fault acceptance. D61 separately owns logging, producer-output and requested journal-temporary bounds; their manifests remain distinct. The existing validator section14 and exact-artifact release remain the next acceptance boundary. Windows remains disabled/open and productionP7 stays gated.

### P6 integration review corrections (2026-11-14)

The existing reviewer identified I1 (unconfirmed Detach failed to mark manual recovery needed) and I2 (failed initial attach leaked provisional local observers). Both were reproduced and corrected with same-PTY reconciliation, local observer retirement and bounded handling of late unclaimed PTY frames. Exact6 correction manifest `/tmp/bigbud-p6-integration-fixes-source.sha256` (04abff00), refreshed78 integration manifest `/tmp/bigbud-p6-integration-final-source.sha256` (8df30bce); original75 remains historical. Focused38 tests and explicit format/lint/400-line/diff checks pass; configured server types and same-reviewer correction acceptance are pending. D61 logging/jobs-output acceptance remains separate; journal guard/temp work is still in progress. Full P6 live fault acceptance and productionP7 remain open.

I1/I2 final check amendment: configured server types initially found one extra inventory-only property in the late-frame test fixture; corrected test1/1 and final configured server types EXIT0. Final6 correction manifest96c97f7e and combined78 af38fda1 supersede the pre-typecheck test fingerprints above; production correction bytes are unchanged. Server slot released. Same-reviewer bounded correction acceptance is next; no P6 live claim.

### Production P7 continuation plan — preparation only (2026-11-14)

Chief authorized this preparation while P6 correction review and live acceptance proceed.
**No production P7 source mutation is authorized before explicit P6 acceptance.** This sequence
implements the existing D7–D10 contract; it does not replace it, reduce nine-provider scope or
promote the experimental CONTROL archive into a production release.

Read-only source reconciliation:

- `startup/config.ts` currently has web/desktop modes, optional authToken and desktop lifecycle
  fields. `server.ts` constructs local Node/Bun PTYs and desktop-oriented services; the remote
  agent adapter wraps those only for selected SSH execution targets. A full-backend archive is
  therefore not yet a remote composition or terminal-independent lifecycle.
- `startup/backendInstance.ts` already acquires the state-directory lock before HTTP/persistence
  and supplies owner identity; reuse this authority instead of introducing another DB owner.
  `process-ledger/Layers/ProcessLedger.ts` tracks provider children and reaps dead-owner records.
  Independent Rust terminal handles must never become children governed by that reaper.
- `server.platform.ts` currently binds TCP; `server.routes.ts` combines client, callback and
  mobile routes. Owner-only Unix-socket client service, separately restricted callbacks and the
  authenticated laptop relay still require implementation and actual transport proof.
- `packages/contracts/src/server/remoteBackendHandshake.ts` is explicitly schema-only. It defines
  durable authority/key/installation identity and a public-safe mobile descriptor; it is not a
  persisted key service, credential authority or authenticated desktop capability handshake.
  Do not add paths, hostnames, credentials or capability lists to that public mobile descriptor.
- `wsNativeApi.ts` and `wsRpcClient.ts` use singletons; `orchestrationDeliveryCursor.ts` keys storage
  by consumer alone. Multi-backend transports, caches, cursors and asset origins remain engineering
  work. Existing local-mode callers retain their current behavior during that extraction.
- The nine-entry `SELECTABLE_PROVIDER_KINDS` already excludes legacy `opencode`; do not repeat that
  completed source change. `server.ts` still composes the legacy manager, and routing text-generation
  consumers remain to reconcile against the earlier cleanup evidence before any removal.

Implement in reviewable increments after the gate, freezing each exact source/check packet:

1. **Remote authority and composition foundation.** Reuse the current state-root lock and shared
   orchestration/persistence/provider services. Add an explicit remote profile with typed-unavailable
   desktop/browser/mobile-control/OS hooks, analytics off unless separately enabled, no desktop
   fd5/6/7 requirements, and startup refusal for missing client authentication. Persist authority
   identity, key epoch and installation guard under the same private state root with atomic creation;
   refuse ambiguous/copied identities and never derive them from an origin/display name. Reuse the
   existing descriptor schema, serving only its public-safe subset at a separately designed boundary.
   Keep authenticated desktop capability/revision negotiation separate from the public mobile shape.
   Focused proof: concurrent first startup, private/symlink/conflicting key files, restart identity,
   copied-root rejection, missing-auth refusal, no desktop side effects and unavailable capabilities.
2. **Independent lifecycle and Rust terminals.** Introduce a local-supervisor transport factory for
   the existing PTY client/owner-store interfaces; the remote backend stores terminal bindings in its
   own database and all user-visible PTYs go through the Rust socket. Remove NodePTY only after auditing
   other consumers. Launch/re-adopt the TS backend outside Rust process/PTY accounting with stable
   lock/socket/start-token evidence outside rotating versions. Implement account-scoped service behavior
   with five crash restarts per five minutes, then needs-repair; never replay turns. Opt-in boot startup
   follows D8 and reports missing user-manager/linger support. Test backend TERM/KILL/restart and Rust
   replacement with the same terminal PID, provider-child cleanup separately, stale/reused PIDs,
   restart-disabled cleanup, bounded crash loops and supported logout/reboot behavior on real hosts.
3. **Authenticated transport and multiple clients.** Split client Unix-socket HTTP/WS from per-thread
   callback TCP; callback listener must reject client RPC and `/ws`. Any TCP client fallback requires
   authentication. Reuse SSH trust and reconnect for laptop-owned tunnels, expose authenticated WS and
   HTTP byte relays, and keep canonical remote events in the remote database. Extract transport/API
   factories from existing singletons; key state, delivery cursors, receipt identities, assets and
   query caches by backend authority plus resource IDs. Test two backends with colliding thread IDs,
   two clients on one backend, fresh-laptop snapshot/tail, 30-minute disconnect, one approval answer,
   duplicate command receipts, incompatible revisions and late frames after host/key replacement.
4. **Workspace ownership and safe runtime updates.** Add shared remote host/account/realpath mode
   reservation; reject conflicting aliases/symlinks and convert only explicitly while idle. Stage
   immutable verified archives under shared remote CAS, separate from the Rust two-build registry.
   Serialize setup-authorized updates, reject viewers, bind interruption consent to the operation,
   close command/scheduler admission before drain, preserve queued work and pending approvals, and
   exclude independent Rust terminals from the drain. Reuse command receipts and existing transactional
   commits. Before migration, enforce offline backup plus DB/WAL/staged/temporary/reserve disk budget;
   recheck under maintenance lock. Test busy deferral, concurrent clients, lost replies, stale consent,
   disk-full, interrupted restore, failed trial and incompatible downgrade without acknowledged loss.
5. **Selected-provider provisioning and full conformance.** Reuse CONTROL archive provenance and
   extraction checks as evidence for the measured artifact only. Add versioned platform/integrity/auth
   recipes for all nine actual registrations, lazy optional dependency boundaries and reuse of compatible
   user-managed tools. Backend setup runs no package lifecycle scripts. Vendor-specific installers need
   their own reviewed consent path. Check noninteractive/service PATH and version-manager discovery;
   preserve explicit paths and report needs-auth/missing prerequisites. Complete all nine real provider
   rows, including supported attachments/tools/questions/cancel/replay/version limits. Preserve historical
   legacy IDs and OpenCode v2 restrictions. Pi X11 dependency absence remains an explicit prerequisite,
   not an accepted provider row or a bootstrap failure inferred from an unloaded optional addon.
6. **Bounds, measurements and release handoff.** Audit ingestion/slow consumers, logs, caches, SQLite
   retention/compaction and temporary-space bounds under actual workload. Compare remote composition
   with the accepted full-backend baseline on authorized protocol/SDK/ACP workloads at 1/4/8 sessions,
   realistic histories and native x64 plus advertised ARM64 tuples. Record runtime-only and inclusive
   resource use separately. CI/signing/publication/license review remain distinct release obligations.
   Production P7 acceptance requires the lifecycle, multi-client, update and nine-provider matrix;
   internal success on one provider or one architecture does not waive the remaining rows.

Packaging inputs for steps5/6 are now supplied by d61's completed read-only section
“P7 packaging inputs and notice provenance” in `/tmp/bigbud-remote-release-verification-20261114.md`.
Use its nine-row prerequisite matrix and exact input/license hashes as the evidence inventory;
do not duplicate it or treat package presence as conformance. CONTROL pins server74f853c3,
SQLite worker d777cd83, Node5ce42ffa, external lock5b3f5645 and corrected PTYcaf60855. It assembles
frozen inputs deterministically; it does not reproduce their upstream builds. Preserve original
provenance and cite the later accepted Debian11 results separately.

Step5 implementation must define selected-provider lazy imports and required remote entrypoints
before pruning. The134 installed external packages/166 lock records do not cover inlined SDKs;
freeze the actual build's source/lock and bundler dependency inventory as well. Preserve worker-relative
SQLite chunks and private Node execPath. Select correct Linux sidecars instead of CONTROL's carried
Darwin binaries, and explicitly allocate served client assets (CONTROL has no dist/client/mobile).
Mobile optional assets remain with their owner. Reuse Copilot's pinned eight-target integrity,
bounded extraction/staging interfaces after exact ownership assignment; local managed-tool authority
does not supply remote setup authority. Do not transplant the desktop npm installer: it runs lifecycle
scripts and its dependency filter differs from tsdown. Preserve OpenCode v2's borrow-only registered
service behavior and existing readiness restrictions; Pi X11/libxcb remains an explicit prerequisite.
CLIProxy requires both its configured healthy proxy and a runnable Claude CLI. SDK/client supply,
CLI/service supply, authentication and actual workload qualification are separate for all nine rows.

Step6 release closure must map shipped bytes to version-matched source and notice evidence, including
project attribution, private Node/SQLite third-party notices, bundled SDKs, native helpers, WASM and
optional assets. CONTROL's runtime contains only Node, and its license-like files are confined to
node_modules; absence of runtime/dist/root notices is an unresolved production packaging input.
Claude agent SDK vendor terms and Copilot CLI redistribution conditions require artifact-specific
resolution; SDK MIT metadata is not a blanket license for the distribution. This offline inventory is
not legal clearance. Future packaging ownership needs immutable target OS/arch/libc/Node ABI/floor,
input/source/build identities, selected providers, closure size/hash and notice hashes, deterministic
membership and extraction verification. Runtime/notice supply must be resolved before production
packaging; native x64/all-nine workload, CI/signing/publication remain distinct acceptance obligations.
No production recipe, shared desktop helper, workflow or manifest edits are authorized by this plan.

Exact first-increment ownership request, **not an assignment already granted**: new
`apps/server/src/server.remote.ts`; concern-based new modules/tests in
`apps/server/src/remote-backend/` for authority persistence and authenticated descriptors;
`apps/server/src/startup/config.ts` plus adjacent remote-profile definitions/tests;
`apps/server/src/server.ts` only for shared composition extraction. Before editing these, chief must
reconcile current generic-composition owners and approve exact affected seams. The first increment
must not modify desktop/mobile manifests, shared artifact/trust schemas, root/Cargo manifests or
mobile gateway/services. Any needed descriptor contract extension must be separately assigned with
mobile-owner review; the existing public descriptor is not permission to edit those services.
Later increments need exact transport, lifecycle, provider, update and external store ownership
before changes; obtain those as the preceding source review makes the next delta concrete.

Mobile handoff occurs only when persisted production authority/key, authenticated runtime ownership,
served descriptor and actual TS lifecycle exist and are reviewed. Optional component compatibility,
staging and rollback interfaces are a separate handoff; current base-agent artifact/CAS machinery
is not that interface. Keep mobile's accepted16+11 path reservations and its sole owner intact.
Each increment uses focused affected-package checks, the same reviewer and sole live validator;
heavy jobs remain coordinated. New dependencies, broad checks, commits and publication require their
existing separate authorization. No second canonical conversation store or new tracking document.

P6 review update: the existing reviewer has accepted the corrected integration source, verified6/6 and78/78, and closed I1/I2 in `/tmp/bigbud-remote-review-p6-inventory.md`. Logging/jobs acceptance remains separate; journal implementation and distinct live/fault acceptance are pending. Primary78 source is held for the sole validator's chief-authorized snapshot. The production P7 plan above remains preparation only.

P6 journal handoff: d61 freezes five paths at6d976f28 after29 isolated-journal,3 restore and9 attach tests plus affected-crate Clippy; initial shared-temp failures and zero-test filter are preserved in its existing report. Cargo slot released. Sole reviewer is reviewing journal5; combined source freeze/live release waits for that verdict. Production FD2 rotation has a bounded proposed stimulus (fresh private log at8MiB-16 plus one malformed frame-length connection), distinct from PTY noise and not yet executed. Integration78/logging/jobs acceptance remains unchanged.

P6 snapshot preparation: candidate93 manifest `/tmp/bigbud-p6-superset-candidate.sha256` (34687c4c) unions final78, logging5, jobs3, pending-journal5 and R1 packaging2 without conflicting paths. Proposed base is the accepted combined P4 snapshot `/tmp/bigbud-p4val12-u1u2i1-20261114130921/src`; all35 latest inherited P4 hashes match that base and current source. Relevant manifests/locks match as recorded in the current report. Validator83 owns the remaining imported-file/build-input closure audit. Candidate status is not acceptance: journal review and any additional dependency provenance must settle before final source hold/snapshot release. Historical manifests are preserved; no whole-dirty-tree copy or tests/builds occurred.

P6 snapshot disposition (supersedes the candidate paragraph above): chief approves the known combined
P4 base plus final accepted overlays, following validator sections17–20. Candidate93 at34687c4c stays
historical because journal J1 requires relationship validation before repair/temp deletion; d61 owns
that correction and review is pending. Final overlay count/freeze waits for accepted corrected journal
bytes. Unmanifested provider/mobile/UI drift and CONTROL recipe non-inputs stay excluded. Snapshot-only
configured server types and scoped agent target check establish coherence before the real build, after
coordinated release; no missing dependency may be silently added. R1 packaging's P2 verifier dependency
is test-only and excluded; its test must not run in that snapshot without the separately frozen input.
Build/live execution remains HOLD. WS backend-restart proof is not packaged app-quit/native UI proof.

P7 legacy selection prerequisite: the existing `/tmp/remote-astra-legacy-provider-audit.md` now records
current hashes for its six-file list, including web fallback, while preserving the historical evidence.
These fingerprints do not retroactively establish hash-proven historical review. Reconcile them with
the existing reviewer before including this cleanup in a production P7 snapshot. Do not repeat the
cleanup, remove historical decoding/retained consumers, or weaken the all-nine conformance plan.
No source edits or tests/builds accompanied this ledger reconciliation.

J1 check handoff: final seven-file manifest170c1a42 independently matches7/7; worker reports32 journal,
3 restore,9 attach and final3 authority tests plus agent Clippy passing. Initial regression/Clippy
failures remain recorded in the existing release-verification report. Final combined187 is stable
atbd63ea76; logging/jobs unchanged. Cargo released; seven files held for the existing reviewer.
No acceptance/build release follows yet. Candidate93 remains historical; expected final union95
waits for J1 acceptance and exact verification. No primary tests/builds were repeated.

P6 final source freeze supersedes the J1-pending handoff: sole reviewer accepts corrected journal7
at170c1a42 and closes J1. Final `/tmp/bigbud-p6-superset-final.sha256` at
`6fd78f6184c6d3cbb6bcddc29729606cf00cb30be4287203fc9d339d927222f6` verifies95/95:
integration78 + logging5 + jobs3 + journal7 + R1 packaging2, with no overlaps. Known P4 base and
current source freshly match35/35 inherited identities;13 root/package/toolchain inputs are equal.
Historical candidate93 remains unchanged. No edits pending in the frozen scope; source held for
sole-validator snapshot ACK. Validator received final N/N; chief delivery failed, so the existing
current report holds the actionable handoff. Snapshot coherence checks/build/live
remain subject to chief release; primary started none. No excluded cleanup is added, and source
acceptance does not close full P6, packaged-desktop evidence or production P7.

P6 execution release/ACK: chief authorizes sole83 snapshot coherence/build/corrected Linux ARM64
fault matrix and later headless Linux-client subset for final95 at6fd78f61. Validator owns all
server/Cargo/build slots. Section22 records `/tmp/bigbud-p6val-20261114165515/src` snapshot ACK
at15:55:32Z:95/95 live-pre/snapshot/live-post, exact95-path delta and Rust187/187. Source-copy hold
is released; accepted bytes remain preserved pending concrete findings. No check/build/live pass
is inferred from ACK, and production P7 remains gated. No unrelated overlays or broad checks.

Acceptance qualification: validator section23 discloses an unauthorized accidental live-host Cargo
check caused by an unquoted report heredoc. It failed for the absent musl target; no pass is claimed.
Validator verified95/95 and187/187 sources plus Cargo inputs unchanged and snapshot untouched.
Only generated target artifacts changed. Chief permits sole83 cleanup of the newly created musl
target directory after ownership/no-job confirmation; shared debug cache stays untouched. Completion
is not inferred from permission. Primary performs no cleanup/recheck. Preserve this qualification
in final acceptance and distinguish subsequent authorized snapshot evidence from the failed command.

P7 steps5/6 packaging preparation is assigned read-only to d61 in its existing report. The nine-row
handoff must distinguish bundled SDK/client, executable/service, native prerequisites, provisioning,
authentication, conformance and redistribution/notice obligations, with exact source evidence. External
package-lock is not the full bundled closure. Preliminary missing notices/mixed-platform assets remain
release-review inputs, not legal clearance or provider acceptance. Preserve selected-only provisioning,
no setup lifecycle scripts, compatible user-tool reuse, historical decode and all-nine conformance.
Name existing interface paths and gaps without assuming a new authority or mobile-component API.
Primary retains composition/plan ownership; no duplicate audit or production source work is authorized.

Desktop lifecycle qualification from mobile owner's final current-report section: normal Quit requests
backend stop without awaiting confirmed exit; Unix SIGTERM and Windows taskkill semantics differ.
Durable UI remote-agent terminal shutdown detaches, while provider stopAll/ACP workspace cleanup can
close provider-created terminals. No universal remote-provider survival claim. Window close, updater
shutdown and explicit Quit are distinct paths, with mascot/platform differences. Source mapping and
headless TERM/KILL are not packaged app.quit/native GUI evidence. A separately coordinated future
validator route needs proven disposable profile/backend isolation, actual app.quit without signal
fallback, observed Electron+backend exits and same-identity terminal reattach after relaunch. Dev
Electron evidence stays development-only. Exact recipe remains mobile-owner read-only preparation;
no launch/check/source change or production P7 gate waiver is authorized by this handoff.

F-P6-STOP live failure remains open pending reviewed delta/live rerun. Primary freezes four PTY paths
at10a02ead (`/tmp/bigbud-p6-stop-20261114/source.final.sha256`): Linux session jobs use verified pidfds
and retained leader/SID authority, with bounded observation before reap; natural shell exit retains
live jobs without signalling and permits later explicit Stop. Final41 Linux PTY tests pass; original
group-only code reproduces the leak in a focused regression. Final Linux Clippy remains blocked by
inherited journal temporary.guard.rs:247 portability cast; that separately owned source is untouched.
Exact static checks pass; source held for reviewer, no corrected live/artifact claim. Original95 and
validator snapshot/failed fixture preserved. Primary Cargo slot released; chief coordinates portability
fix and reviewed new artifact/rerun. Detailed failures/limitations remain in the existing current report.

Latest live disposition: validator section24 applies only to final95 source6fd78f61, agent60350bbb
and server5674a54f. Passing baseline/inventory/Detach/reconnect/headless restart/diagnostics/noise/log
rows remain credited;90s aggregate refusals do not prove per-caller attempt bounds. F-P6-STOP,
F-P6-INPUT, F-P6-RECOVERY and F-P6-ATTACH-HANG remain open; replay-gap presentation is partial,
ProcessRequest queue stimulus unrun, Linux-client dependent run held. Invalid marker/port fixtures
remain void. Physical crash outcomes and native/packaged lifecycle proof stay separately labelled.
Primary explicitly releases only chief/reviewer-agreed INPUT5 client paths to d61, preserving durable
unknown-at-most-once guards. Full receipt reconciliation/native/protocol scope is not transferred.
Stop4 stays frozen for review; journal portability fix is d61's exact separate path. Primary Cargo
slot was released; recheck requires coordinated handoff after the frozen portability overlay.
No new source mutation, live rerun or production P7 waiver follows from this reconciliation.

Current correction amendment: journal guard25fea52d has same-reviewer source acceptance and configured
Linux Clippy0 (checked5 digest85496485); prior portability blocker is closed with failed logs retained.
Stop remains changes-requested for STOP-R1 opaque comm byte parsing and STOP-R2 new-member scan
activity fencing. Primary corrects child4 with targeted real-process/interleaving regressions, then
same-reviewer/new-artifact live Stop acceptance. Expanded34 INPUT ownership is now explicitly released
to d61 under the accepted protocol1.7/atomic receipt/authority design; earlier INPUT5-only notes are
historical. Cold-owner attach hook remains d61-owned; primary's manager-side15-second observer bound
and evidence-based RECOVERY work remain separate. P6/production P7 acceptance is not inferred.

Stop correction92c4c9a0 is now same-reviewer source/check ACCEPTED: STOP-R1/R2 closed,43 LinuxPTY
regressions plus final parser/Clippy pass; failed logs retained. Corrected-artifact live Stop stays open.
Manager five-path correction bounds existing Attach caller15s without cancelling shared recovery,
forwards distinct replay-loss notices with bounded deduplication, and adds existing project Reconnect
recovery guidance.14manager and12admission focused tests pass; configured server types pending.
RECOVERY requires acceptance of the existing explicit managed restart route after verified death/new
epoch, not an implicit new launch from failed install/open. No silent old-owner continuity or pin
release. Validator section27 original60350bbb closes public ProcessRequest output/attach/cancel proof;
private queue occupancy and native GUI/productionP7 claims remain separately scoped.

Managed-restart live expectations are now resolved from existing source and reviewer section26:
explicit project/target-bound restart drains owned work (TERM then bounded force/settlement), rather
than requiring idle PTYs. It authenticates a different epoch only after independent death proof;
old resources cannot migrate/replay/recreate. Real exit receipts and unknown runtime interruption
have different durable owner/pin outcomes. Test the existing public server.restartRemoteAgent route
on the chief-approved new fixture after combined source/artifact release; no implicit install/open
restart or universal public-path failure claim. Exact cold-owned15-second hook remains d61-owned.

Evidence qualification (validator sections31/33): P6-4c's shared fixture HOME allowed background
reconciliation of preserved targets and mutated B/C; C launch became proven-dead and pins4→3,
with unknown removed-pin identity because no complete before-registry exists. Earlier blanket
preservation wording is superseded; no fabricated restoration or causal product claim. G's recorded
functional pass remains qualified, not repeated. Future backend runs need target-isolated HOME/DB,
strict SSH allowlist/known_hosts/denylist and full before/after registries; fresh H1/H2 by default.
Manager5 configured types now run in chief-approved isolated accepted95+INPUT5+manager5 closure,
excluding moving INPUT34; actual exit and same-reviewer source acceptance remain pending.

Manager typecheck recovery: original isolated configured check completed EXIT2, not pending/pass.
Failures are omitted scripts dependency links and desktop packaging declaration inputs in the check
copy. Original5537files/88links and both frozen source packets remain unchanged. Repaired only
accepted-base transitive check inputs (3files/16links), recorded separately; coordinated recheck
pending. No product-source expansion, live desktop edit, dependency change or accepted Stop rerun.

Manager corrected isolated configured server check now EXIT0 after exact accepted-base3file/16link
closure repair. Post5540files/104links/dependency hashes unchanged; manager22240dd4 and Stop92c4
remain frozen. Original EXIT2 preserved as incomplete check-copy failure. Slot released to d61;
same-reviewer manager source verdict pending. No moving INPUT34/combined or live P6 acceptance.

Manager5 at22240dd4 is now same-reviewer bounded source/check ACCEPTED, no blocking findings.
Configured corrected isolated server EXIT0 and exact source/closure preservation are recorded;
original EXIT2 remains disclosed. Manager-side Attach wait and replay-gap latch defects are closed
at this scope only. Cold attach/INPUT34, combined validation and affected live reruns remain open.
Slots released to d61; do not repeat accepted manager/Stop checks absent a new change/finding.
Combined freeze must use final accepted INPUT34 overlays plus Stop4/portable guard/manager5 on the
known accepted95 base; no moving-source or blanket shared-tree inclusion. ProductionP7 stays gated.

P6 corrected source freeze: sole c996 now accepts INPUT37/R1 at6d281ad5 with actual final configured server types EXIT0 and INPUT-R1 closed. `/tmp/bigbud-p6-superset-corrected.sha256` SHA256 `4af200f5488414ddbc6d2c0d2c3b2f1f0408aa165505f528e35874e335f8d843` verifies123/123: original95 plus latest INPUT37 (17 replacements/20 additions), accepted Stop4+portable guard (1 replacement/4 additions), and manager5 (1 replacement/4 additions). All INPUT5 paths are superseded, none omitted. Exact ordered manifests and supersession paths are recorded at the current-report top; original95 and failed candidate853fb5a4 remain immutable. Known P4 base verifies35/35, with only the accepted manager Admission guidance intentionally superseding an inherited P4 path in the corrected tree. Thirteen root/package/build inputs match base/original/current; bounded relative-import audit resolves483 references, not a compiler claim.

Expected fixture identity: protocol1.7, version `0.3.3-p6.4af200f54884`, buildDigest equal to the full corrected manifest digest. No binary hash exists yet. Sole83 section36 snapshot ACK is now recorded at `/tmp/bigbud-p6val-corr-20261114224315/src`: exact123 overlays, live-pre/snapshot/live-post123/123, exact47-path delta from original95. Primary reverified current/snapshot123/123; the copy hold is released and accepted source remains unchanged. Combined snapshot coherence/build/live execution still requires chief release and fresh per-target HOME/DB/SSH isolation. No unmanifested dirty overlays, duplicate tests or new source review. Section31 B/C contamination and unknown removed C pin remain qualifications; section23 failed host-check disclosure and historical failed logs are preserved. Full P6 and production P7 remain gated.

### Completion supervision checkpoint — 2026-11-15

Chief BB (`6e743c6a-c614-448b-855f-a662eecbb3ef`) now coordinates the existing workers. The current-report top contains the concrete remaining-work ledger, preserving historical evidence. Read-only source inspection confirms the P7 six-increment plan remains necessary: web/desktop-only startup, local PTY composition, combined TCP routes, schema-only authority descriptor and single-backend client/cursor entrypoints are not production remote ownership. P8 durable authenticated peer dispatch remains later engineering. No speculative implementation or repeated accepted review/check was performed.

Corrected123 `4af200f5` remains unchanged and snapshot-acknowledged. Validator §37 reports configured server types EXIT0; scoped ARM64 agent Cargo coherence is still blocked on controlled OrbStack recovery. Sole83 alone owns that current check release. Artifact builds, fixture signing and isolated affected live runs require subsequent chief release; Linux-client proof follows core. Production P7 starts only after explicit P6 acceptance and exact shared-seam ownership, then P8 follows P7. Existing legacy-selection cleanup must be reconciled, not rewritten; d61 retains packaging/INPUT scope and its nine-provider inventory.

The external engine stop ended preserved-container processes. Later reads are post-engine-stop evidence, not continuity; filesystem/registry persistence remains unverified. Retain §31 B/C contamination and unknown C pin plus §23 incident. Fresh per-target isolation remains required. Native Windows client/security/packaging, native x64, real provider/auth/workload, release CI/notices/signing/publication and multi-host peer infrastructure remain distinct prerequisites; macOS/Windows remote hosts remain non-goals. This checkpoint is progress accounting, not P6/P7/P8 completion.

Completion follow-up: validator §37 addendum2 records actual pinned ARM64 Cargo/docker EXIT0,
corrected123 unchanged and prior configured server types0 reused. Coherence is PASS. Chief BB
releases only §35 steps4–5 (frozen-snapshot artifacts/identity and fresh fixture signing), not live
execution or production P7. All nine preserved hosts remained exited with restart policy no;
pre-stop runtime evidence remains lost. D61 has no independently authorized source fix remaining;
use its existing nine-provider matrix at `/tmp/bigbud-remote-release-verification-20261114.md:923`.
Production recipe scope waits for P6 acceptance, exact allocation and composition/closure inputs;
provider/native/conformance/notices/CI/publication gates remain separate. No duplicate checks.

Validator §38 artifact/signing milestone is accepted by chief BB: server38e97147, stripped
ARM64 agent0bde98f8 (2494856 bytes), fresh signed install-source59469fc0; source123 intact,
protocol1.7, coherent build/identity/static/signature evidence all pass. This supersedes the
artifact-pending gate, not live acceptance. Sole83 now has S1–S5 affected live release on NEW
pinned-port targets, with explicit denylist no-exec proof while preserved hosts remain stopped
and read-only cp/export registry/filesystem snapshots accounting for mounted volumes. No preserved
starts; §§23/31/37 remain qualified. Linux-client subset and production P7 remain gated. Primary
retains source ownership and responds only to concrete findings; no duplicate tests or edits.

S1 live milestone (chief relay, 2026-11-15): sole83 reports STOP TREE PASS on corrected agent
0bde98f8. Target SID job-control/double-fork/pipeline members ended; sibling PTYs, supervisor
and outside control survived, repeat Stop was idempotent, inventory stopped/pidnull and sibling
echo passed. New host33101 torn down; preserved states unchanged for this scenario. Detailed
validator result pointer is pending at this ledger read (§38 is still the report's last section).
Bounded S1 acceptance does not close P6: S2 proceeding, S3–S5 remain; Linux-client and production
P7 gates unchanged. No duplicate validation/source changes; original failures and incident scope retained.

S1 audit correction: 3 non-probe BLOCKED read-only Manager.remote-inspection ps attempts used
wrapper-excluded options on allowlisted33101; real SSH was not invoked. All87 ALLOW entries
were33101, with zero non-allowlisted contact. Direct Stop/inventory/process acceptance stands.
Chief keeps the frozen wrapper for S2–S5, explicitly suppressing/leaving agent-detection inspection
unexercised; no dependent acceptance is inferred. No wrapper/source change or repeat validation.

S2 bounded milestone (chief relay): five-PTY disruption/input availability PASS on0bde98f8
through backend crashes,20-second outage,host-key mismatch,write crash and ambiguous pending
input. Same PIDs,first subsequent input accepted on all sessions,no duplicates; ambiguous input
delivered once,outage-unsent input not replayed. Manual retry was unnecessary and NOT live-tested;
sole83 is directed to cover required same-observer retry and identify receipt/no-byte observations
explicitly. Legacy no-digest records retain read-only/focused-test scope only. ALLOW232 all33102;
BLOCKED14 known suppressed inspection class,no inspection acceptance. Preserved states unchanged,
new host torn down. S3–S5,remaining S2 coverage,Linux-client and overall P6/P7 gates remain open.

Warm Attach live defect correction (2026-11-15): original S3b evidence showed cached running/dead
PID success before transport callbacks; concurrent warm callers took15s/30s because the deadline
excluded lock wait. Exact10 delta015d91a7 now requires a fresh same-PID running attachment and
places explicit Attach's15-second caller bound around the queue, with observation-only cancellation
through warm/cold recovery. Identity/exit/epoch races refuse stale success.80 focused tests pass,
explicit static checks pass(max399), configured server types EXIT0 on a separate corrected123+10
copy. Original123 snapshot and failed fixtures preserved; RED and fixture-failure logs retained.
Source frozen for same c996 review; slot released. This is source/check readiness, not live S3/P6
acceptance. Managed-restart admission findings remain separate; production P7 remains gated.

Warm review follow-up: c996 requested WARM-R1/R2/R3 corrections (canceled observer shared-state
poisoning, recovery replacing original PID, and final receipt uncertainty returning success).
Historical015d91 remains unaccepted/preserved. Correction13 manifest13624ec6 now retains caller
cancellation isolation and guards late failure by attachment revision, checks original PID before
recovery mutation, and asserts input usability after final shared reconciliation without extra
retries/replay. Seven real RED regressions now GREEN;106 focused tests/14 files pass, explicit
format/lint/diff/400-limit pass(max398), configured isolated server types ACTUAL0. Original123
snapshot unchanged; check-copy20450files/245links unchanged except server tsbuildinfo. Same c996
re-review requested; source held and slot released to d61. MR-ADMISSION remains separately owned;
no new build/live/P6/P7 acceptance. Original failed evidence and all incident qualifications retained.

Validator §39 consolidation: S1/S2/S5 PASS on0bde98f8/38e97147; S3 PARTIAL pending warm
correction, S4 H1/H2 failed prepared-admission reconciliation (d61). H1b managed Restart without
failed-install admission passed; H2b container restart preserved boot_id, so actual prior-boot
recovery remains live-unproven. Manual same-observer receipt retry remains separate from observed
S2 availability. Sole83 owns retained s3b/h1/h2, all backends/transports stopped. Nine stopped
preserved-host filesystem/registry/log snapshots unchanged; runtime continuity lost in §37 is
not restored and §31 contamination remains. Frozen-wrapper inspection suppression remains explicit.
Affected new-artifact S3/S4 and then separately released Linux-client precede P6 acceptance;
no duplicate P6-7/P6-4b/P6-4c validation or production P7 work.

Warm13 final review: c996 durably ACCEPTED13624ec6 source/check and closed WARM-R1/R2/R3
with no additional blocker. Existing106tests/14files,configured isolated server types0 and
explicit13 static checks accepted without reviewer reruns. Source held; slot released; exact
manifest and queue-inclusive15s contract handed to chief/sole83. Separate MR-ADMISSION review
and combined artifact/isolation release precede affected S3/S4 live acceptance. Warm live defect,
prior-boot proof, Linux-client and overall P6/P7/P8 gates remain open.
