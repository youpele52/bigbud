# Provider integration upgrade

Status: Local implementation verified 2026-12-18 after two plan review/fix rounds, two implementation review/fix rounds and independent acceptance review. Target: a retained `provider-upgrade` worktree from local `dev`. No publishing. This plan supersedes the earlier suggestion to keep updating the legacy SDK. Remove `@opencode-ai/sdk` including `/v2`, not access to historic conversations. Update 2026-12-18: committed to local `dev` as `0e93e1d655`; the `provider-upgrade` worktree and branch were removed afterwards. Post-commit review fixes are recorded under [Post-commit review fixes](#post-commit-review-fixes).

## Phase 0 — Baseline and entry gates

- After explicit worktree confirmation, recheck `git status -sb`, HEAD, index, changed paths and free space. Initial dev 72bd19b84c, seven ahead of origin, 21 modifications and two untracked CUA plans at creation. Changes may continue in parallel. Refresh the snapshot immediately before creation. Keep original dev and index untouched; reproduce staged and unstaged binary diffs separately and copy exact nonignored untracked paths without dereferencing links. Verify HEAD, index diff, unstaged diff, file modes, symlink targets and SHA-256 for regular files. If source changes mid-copy, reconcile nonoverlapping paths and stop on conflicts. No staging upgrade changes, commits, pushes, stashing, destructive cleanup, merge or removal. Save this plan under `docs/plans/2026-12-18-provider-upgrade-plan.md` in the new checkout. Do not copy ignored credentials or share mutable node_modules. Preserve snapshot files throughout and distinguish them from upgrade edits at handoff.
- Read project rules and any scoped instructions. Pin the verified stable release set below; compare upstream declaration/JSON schema changes from current versions, check engines, integrity, local patches and export paths. Recheck if the target has changed before phase 0. No user-global installer changes or live credentialed requests. Use isolated temporary state, synthetic conversations, mock clients and loopback transports. Establish a before/after record of focused tests and package checks below. Do not run broad checks. Check disk before generating packaging outputs.
- Probe `@opencode/client` Promise and service imports with the current patched Effect before changing other dependencies. If incompatible, isolate the optional client graph at a plain-data boundary, never override workspace Effect or fake native qualification. Block an unapproved workspace migration; continue independent phases. For each phase update the relevant manifest and lock together; avoid unrelated lock churn. Revert strategy: keep dev untouched, correct individual upgrade hunks against the saved baseline, never reset the worktree or downgrade a user's daemon database.

## Phase 1 — Claude Code

Update `apps/server/package.json` and `CLAUDE_AGENT_SDK_VERSION` references from 0.3.310 to 0.3.352. Keep the configured CLI authoritative. In `apps/server/src/provider/Layers/Claude` use SDK declarations for Query controls and stream discriminators. Retain the current permission boundary and startup behavior. Explicitly handle actual applied mode, unavailable confirmation, and failure without reporting a false transition. Use compatible MCP delivery for older CLIs (<2.1.326) and unknown versions without leaking settings; confirm eligibility before using initialization. Do not send control messages in a prompt stream.

Pass criteria (named stems below are `.test.ts`): `Adapter.session.mcp`, `Adapter.session.options` cover old, current, unknown and remote CLI startup; `Adapter.session.permissions`, `Adapter.approval.cancellation`, `Adapter.sdk.routing` cover differing or missing effective mode, denied/cancelled tools, model switches and correct turn ownership. `Adapter.stream`, `Adapter.utils.sdk.result`, `Adapter.stream.rateLimits`, `Adapter.sdk.messages.tasks`, `Adapter.stream.subagents.replay` cover partial aborted replies, multi-block completion, structured rate limits, unknown events and resumed tasks ending once without replay. `Adapter.maintenanceDecision` must still isolate tools, plugins, MCP, settings, persisted sessions and diagnostic data. Use fake queries, never a paid turn.

## Phase 2 — Pi

Upgrade bundled `@earendil-works/pi-coding-agent` 1.4.0 to 1.10.0, including remote pins, extension imports, binary staging and test fixtures. Confirm `rpc-entry` and adjacent `cli.js` resolve in installed and packaged layouts. Keep explicit external CLI and SSH target selection; no silent substitution. Under `apps/server/src/provider/Layers/Pi`, exercise `RpcProcess.capabilities`, `RpcProcess.lifecycle`, `RpcProcess.promptDispatch`, `RpcProcess.owner.production` and `RpcProcess.owner`: handle old capabilities, RPC errors, `agent_settled`, queued abort, large lines and exits, no duplicate extension/session startup, no unknown-effect resend or remote-to-local fallback. Check isolated `--version` and no-model startup where supported.

## Phase 3 — Codex

Treat 0.177.4 to 0.179.0 as an app-server wire upgrade, not a new app dependency. Compare the versioned official protocol (including 0.178.0); record deltas for used methods and notifications. Adapt only affected schemas/handlers in `apps/server/src/codex` and Codex adapter. Keep configured binary, channel, old compatible clients, saved model, effort, IDs, workspace restrictions and approval prompts. Test `codexAppServerManager.transport`, `.pendingStarts`, `.startSession.pendingStart` plus affected approval/recovery fixtures. Require explicit permission on escalation, typed request IDs, no reconnect duplicates, no retry of possibly applied writes, no automatic widening of feature gates. No TUI-only features or global upgrades.

## Phase 4 — OpenCode V2

Pin `@opencode/client` 2.1.4 to 2.6.4. Verify `Client.sdk.ts`, both dynamic imports, optional peers, schema/protocol resolution and actual bundled Promise calls against loopback fixtures. Compare used HTTP contracts, limits, RPC allowlists and form/permission behavior. Update generated files only through their generator. Distinguish shared service discovery and owned development binaries. Do not restart, replace or migrate a shared service. Under `apps/server/src/provider/Layers/OpencodeV2`, run `Compatibility.contract`, `NativeCompatibility.gate`, `NativeCompatibility.runtime.guard`, saved permissions, background restart and affected enrollment/remote tests. Require failed auth, stale grants and unknown versions to fail closed, deny precedence preserved, reconnect without duplicate effects and no fallback. Never label untested native versions qualified.

## Phase 5 — Remove legacy execution

Trace all SDK consumers including `provider/Layers/Opencode`, `provider/Services/Opencode`, managed probes, `orchestration-tools/orchestrationMcpBridge.session.ts`, `git/Layers/RoutingTextGeneration.ts`, layer wiring and provisioning. Extract only genuinely shared pure helpers first. Remove obsolete adapter/manager, title/summary execution, discovery, bridge registration, tests solely for removed behavior and package/tsdown references. V2 generation is for V2 only. Preserve persisted `opencode` identifiers, decoders, read-only rendering, legacy guidance and migration paths. No ID rewrites, legacy process launch or automatic V2 conversion.

Pass `provider/optionalSdk.bootstrap.test.ts` with legacy package absent, both when V2 works and when optional V2 imports are missing. Test `ProviderService.opencodePolicy`, `ProviderService.operations.opencodePolicy`, `ProviderCommandReactorSessionOps.opencodePolicy`, `decider.opencodePolicy`, `wsBootstrap.opencodePolicy`, routing, `LegacyOpencodeNotice.test.tsx`, `ChatViewChatBody.legacy.test.tsx` and cold restart of historical transcripts. Assert no legacy runtime dependency in source, lock graphs, server bundle, staged desktop or remote artifact.

Remove legacy `opencode-windows-*` downloads and staging from `scripts/lib/desktop-artifact/build.runtime.ts` and its build callers. Remove legacy packaged binary PATH injection through `apps/desktop/src/backend/backendManager.ts`, `backendEnv.ts` and `apps/desktop/src/env/pathResolver*`. Test Windows x64/arm64 staging and desktop environment construction: no legacy binary, no PATH shadowing, no implicit install; configured V2 shared-service discovery and unrelated helpers must work unchanged.

## Phase 6 — Packaging and focused verification

- Audit `bun.lock`, `apps/server/package.json`, `apps/server/tsdown.config.ts`, `scripts/remote-backend-graph/{package.json,package-lock.json,licenses/manifest.json}`, `scripts/build-remote-backend-graph.{policy.data,policy,vendored}.ts`, desktop artifact runtime lists, sleep/wake sources and relevant documentation. Regenerate affected metadata from actual bytes; review changed dynamic-code regions before updating pins. No widened allowlists. Check `build-remote-backend-graph.policy.test.ts` and `.vendored.test.ts`, affected desktop staging and standalone/remote boot with provider executables absent. Verify real package resolution, not only mocks. Record unavailable cross-platform evidence separately from local checks.
- Respect `docs/COMMANDS.md:36`: obtain explicit approval before affected-package typechecks or other package-wide checks. Without approval run file-focused checks only and leave the required package typecheck gate open. Do not infer workspace-wide authorization. Run `format-lint-test-fixer` on upgrade changes only. Check explicit file list (nonempty) for <=400 authored code/test lines, `bun run oxfmt --check <paths>`, `bun run oxlint <paths>`, `bun run --cwd <affected-package> typecheck` (server with `NODE_OPTIONS=--max-old-space-size=12288`), `bun run --cwd <package> vitest run <named paths>` and `bun run --cwd apps/web test:browser <named paths>` for web changes. Exercise UI through the dev server if changed. Apply crate-scoped Rust checks only if affected. Verify docs links and `git diff --check`, including new files. No root checks, live installations or new hosted jobs without approval.

## Phase 7 — Review and handoff

After checks pass, run two sequential review-fixer rounds against all phases. Reproduce failures, fix using code-consistency patterns, rerun affected checks after each round, then use an independent review to confirm all acceptance criteria. Separate baseline failures, unsupported external gates and local regressions. Report exact changes, commands and evidence, missing items and reasons, code and plan verdicts, worktree path and git status. Keep worktree/branch and uncommitted changes until explicit merge authorization. Never claim a gate passed without evidence.

## Local acceptance evidence

Base `72bd19b84c` on `provider-upgrade`. The 23 copied files were independently checked against their original hashes. The change is uncommitted. (Update: it was later committed to `dev` as `0e93e1d655` and the worktree removed.) No global binaries, production credentials or daemon databases were modified. No workspace-wide checks were run.

The first server check used a compiler cache from before `bun run --cwd apps/server prepare`. The prepared compiler passed with a fresh build-info file and with the standard package command. The first implementation review caught a missing permission confirmation and a stale CLI version cache; the second review found no additional defects. Codex 0.179.0 changed no required request shape used here. The added escalation case verifies separate approvals, not a local CLI upgrade.

The 116-file selection below passed 821 tests. A further five files passed 24 queued-interaction, recovery and simulated remote checks. Chromium passed 17 setup tests. The standalone server and both relays built. Each unsigned Linux graph passed strict closure validation (861 reachable modules, 26 reviewed loader sites, 161 notice entries). Host Node smoke-tested startup; cross-target binaries were not executed. The isolated bundled Pi probe returned 1.10.0 and answered `get_state` with the generated bridge and networking disabled. No authenticated provider turns, native OpenCode release qualification, real SSH mutations, signed artifacts or Windows installer runs are claimed.

### Reproduction commands

Run in the retained worktree (now removed; run from `dev` at or after `0e93e1d655`) with a separate empty `CHECK_TMP` directory for fresh build-info files. The scoped Oxc commands were run on explicit upgrade paths, excluding the copied baseline, generated lockfiles, third-party notices and data fixtures.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --cwd apps/server prepare
for package in apps/server apps/desktop apps/web scripts; do
  NODE_OPTIONS=--max-old-space-size=12288 bun run --cwd "$package" typecheck --tsBuildInfoFile "$CHECK_TMP/${package##*/}.tsbuildinfo"
done
bun run --cwd apps/server thread-tools:manifest:check
bun run --cwd apps/server thread-tools:native-qualification:check
bun run --cwd apps/server tsdown
bun run --cwd apps/server tsdown --config tsdown.clientRelay.config.ts
node apps/server/dist/bin.mjs --help
bun run --cwd apps/server vitest run src/codex/codexAppServerManager.interactions.test.ts \
  src/codex/codexAppServerManager.pendingStarts.test.ts \
  src/codex/codexAppServerManager.startSession.pendingStart.test.ts \
  src/codex/codexAppServerManager.transport.test.ts \
  src/git/Layers/ClaudeTextGeneration.cliProxy.test.ts \
  src/git/Layers/OpencodeV2TextGeneration.test.ts \
  src/git/Layers/OpencodeV2TextGeneration.uncertainty.test.ts \
  src/git/Layers/RoutingTextGeneration.metadata.test.ts \
  src/git/Layers/RoutingTextGeneration.opencodeLegacy.test.ts \
  src/git/Layers/RoutingTextGeneration.opencodeV2.metadata.test.ts \
  src/git/Layers/RoutingTextGeneration.opencodeV2.recovery.test.ts \
  src/git/Layers/RoutingTextGeneration.policy.test.ts \
  src/git/Layers/RoutingTextGeneration.sdk.metadata.test.ts \
  src/orchestration-tools/PiOrchestrationBridge.template.question.test.ts \
  src/orchestration-tools/PiOrchestrationBridge.test.ts \
  src/orchestration-tools/ThreadRemoteAgentTools.test.ts \
  src/orchestration-tools/htmlRenderTool.bridges.test.ts \
  src/orchestration-tools/orchestrationMcpBridge.test.ts \
  src/orchestration-tools/remoteAgentTool.templates.test.ts \
  src/orchestration-tools/threadOrganizationTool.templates.test.ts \
  src/orchestration-tools/threadRenameTool.templates.test.ts \
  src/orchestration-tools/threadSummaryTool.templates.test.ts \
  src/orchestration/Layers/PromptSuggestionReactor.uncertainty.test.ts \
  src/orchestration/Layers/ProviderCommandReactorSessionOps.opencodePolicy.test.ts \
  src/orchestration/Layers/ProviderCommandReactorSessionOps.settings.registry.test.ts \
  src/orchestration/decider.opencodePolicy.test.ts \
  src/provider-provisioning/recipes/index.test.ts \
  src/provider/Layers/Claude/Adapter.approval.cancellation.test.ts \
  src/provider/Layers/Claude/Adapter.approval.races.test.ts \
  src/provider/Layers/Claude/Adapter.approval.settlement.test.ts \
  src/provider/Layers/Claude/Adapter.maintenanceDecision.test.ts \
  src/provider/Layers/Claude/Adapter.recovery.dedup.test.ts \
  src/provider/Layers/Claude/Adapter.recovery.routing.test.ts \
  src/provider/Layers/Claude/Adapter.recovery.test.ts \
  src/provider/Layers/Claude/Adapter.resume.test.ts \
  src/provider/Layers/Claude/Adapter.sdk.messages.tasks.test.ts \
  src/provider/Layers/Claude/Adapter.sdk.routing.test.ts \
  src/provider/Layers/Claude/Adapter.sdk.test.ts \
  src/provider/Layers/Claude/Adapter.sdk.upgrade.test.ts \
  src/provider/Layers/Claude/Adapter.session.mcp.test.ts \
  src/provider/Layers/Claude/Adapter.session.mcpDelivery.test.ts \
  src/provider/Layers/Claude/Adapter.session.options.test.ts \
  src/provider/Layers/Claude/Adapter.session.permissions.test.ts \
  src/provider/Layers/Claude/Adapter.session.traits.test.ts \
  src/provider/Layers/Claude/Adapter.stream.rateLimits.test.ts \
  src/provider/Layers/Claude/Adapter.stream.subagents.replay.test.ts \
  src/provider/Layers/Claude/Adapter.stream.test.ts \
  src/provider/Layers/Claude/Adapter.tasks.ownership.test.ts \
  src/provider/Layers/Claude/Adapter.utils.sdk.result.test.ts \
  src/provider/Layers/OpencodeV2/Application.consent.test.ts \
  src/provider/Layers/OpencodeV2/Client.test.ts \
  src/provider/Layers/OpencodeV2/Compatibility.contract.test.ts \
  src/provider/Layers/OpencodeV2/Development.provider.current.test.ts \
  src/provider/Layers/OpencodeV2/Development.shared.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.gate.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.qualification.assemble.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.qualification.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.retained.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.runtime.guard.test.ts \
  src/provider/Layers/OpencodeV2/NativeCompatibility.upgrade.test.ts \
  src/provider/Layers/OpencodeV2/Orchestration.enrollment.restart.test.ts \
  src/provider/Layers/OpencodeV2/Packaging.artifacts.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.background.restart.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.instructions.fences.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.instructions.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.instructions.transport.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.mcp.quarantine.test.ts \
  src/provider/Layers/OpencodeV2/Runtime.permissions.saved.test.ts \
  src/provider/Layers/OpencodeV2/ServerManager.ownership.test.ts \
  src/provider/Layers/OpencodeV2/ServerManager.sshOwner.test.ts \
  src/provider/Layers/OpencodeV2/ServerManager.test.ts \
  src/provider/Layers/OpencodeV2/SharedService.discovery.test.ts \
  src/provider/Layers/OpencodeV2/SharedService.lifecycle.test.ts \
  src/provider/Layers/OpencodeV2/SharedService.protocol.direction.test.ts \
  src/provider/Layers/OpencodeV2/SharedService.protocol.test.ts \
  src/provider/Layers/Pi/Adapter.lifecycle.contract.test.ts \
  src/provider/Layers/Pi/Adapter.stream.asyncSubagents.test.ts \
  src/provider/Layers/Pi/Adapter.stream.liveText.test.ts \
  src/provider/Layers/Pi/Adapter.stream.missingAgentEnd.test.ts \
  src/provider/Layers/Pi/Adapter.stream.promptQueue.test.ts \
  src/provider/Layers/Pi/Adapter.stream.turnLifecycle.test.ts \
  src/provider/Layers/Pi/Cli.test.ts \
  src/provider/Layers/Pi/PiRemoteWorkspaceBridge.test.ts \
  src/provider/Layers/Pi/RpcProcess.capabilities.test.ts \
  src/provider/Layers/Pi/RpcProcess.lifecycle.test.ts \
  src/provider/Layers/Pi/RpcProcess.owner.production.test.ts \
  src/provider/Layers/Pi/RpcProcess.owner.test.ts \
  src/provider/Layers/Pi/RpcProcess.promptDispatch.test.ts \
  src/provider/Layers/Pi/RpcProcess.test.ts \
  src/provider/Layers/ProviderAdapterRegistry.test.ts \
  src/provider/Layers/ProviderRegistry.publication.test.ts \
  src/provider/Layers/ProviderRegistry.remoteWorkspace.test.ts \
  src/provider/Layers/ProviderService.opencodePolicy.test.ts \
  src/provider/Layers/ProviderService.operations.opencodePolicy.test.ts \
  src/provider/Layers/ProviderUsageAccounting.canonical.test.ts \
  src/provider/optionalSdk.bootstrap.test.ts \
  src/provider/providerSessionModelSwitch.test.ts \
  src/provider/providerUsageLimits.http.test.ts \
  src/provider/providerUsageLimits.normalize.test.ts \
  src/ws/wsBootstrap.opencodePolicy.test.ts
bun run --cwd apps/desktop vitest run src/backend/backendEnv.packagedHelpers.test.ts \
  src/backend/backendEnv.sshOwner.test.ts \
  src/backend/backendEnv.systemMonitor.test.ts \
  src/backend/backendManager.mobileGateway.test.ts \
  src/backend/backendManager.ownershipHandoff.test.ts \
  src/backend/backendManager.test.ts \
  src/backend/mobileGatewayOwner.test.ts \
  src/env/pathResolver.platform.test.ts \
  src/updater/windowsUpdateTargets.test.ts
bun run --cwd apps/web vitest run src/components/chat/common/LegacyOpencodeNotice.test.tsx \
  src/components/chat/view/chat-view/ChatViewChatBody.legacy.test.tsx \
  src/components/settings/ProvidersSettingsSection.opencode.summary.test.ts
bun run --cwd scripts vitest run build-remote-backend-graph.notices.test.ts \
  build-remote-backend-graph.policy.test.ts \
  build-remote-backend-graph.regionHash.test.ts \
  build-remote-backend-graph.stage.test.ts \
  build-remote-backend-graph.vendored.test.ts \
  lib/desktop-artifact/copilotRuntime.test.ts \
  lib/desktop-artifact/resources.test.ts \
  lib/sleep-wake-probe.test.ts
bun run --cwd apps/server vitest run src/codex/codexAppServerManager.{interactions.queued,controls.interactions}.test.ts src/provider/Layers/Codex/Adapter.recovery.test.ts src/provider/Layers/OpencodeV2/{sshOwner.opencodeV2Composition,sshOwner.opencodeV2Source}.test.ts
bun run --cwd apps/web test:browser src/components/chat/provider/useOpenCodeRuntimeSetup.browser.tsx
for target in x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu; do
  bun run remote-backend-graph --target "$target" --dist apps/server/dist --output "$CHECK_TMP/$target" --list-loader-sites
done
```

## Post-commit review fixes

Round 1 of the review of `0e93e1d655`, applied uncommitted on `dev`:

- Restored the OpenCode Markdown agent system prompt hash in `DiscoveryRegistry.ts`; OpenCode V2 native agent source matching depends on it.
- Removed the four deleted legacy OpenCode test files from `.config/test-file-length-baseline.json`.
- Claude: the MCP delivery probe is injectable separately from `createQuery`, and `Adapter.session.mcpDelivery.test.ts` checks `argv` for old, unknown and failed probes, `initialize` for 2.1.326+, and remote workspace sessions. The probe now runs alongside bridge setup and is joined before the query options are finalised; no version cache was added.
- Added `RoutingTextGeneration.opencodeLegacy.test.ts`: historical `opencode` selections fail title and summary generation and never reach OpenCode V2.
- Pointed removed legacy file links in the provider integration checklist at `e5a3147c28` and updated the remote backend handoff inventory to the current bundle.

Round 2, also uncommitted on `dev`:

- Restored the two OpenCode V2 routing tests that `0e93e1d655` deleted as legacy, renamed `RoutingTextGeneration.opencodeV2.metadata.test.ts` (metadata fence success, rejected fence with no `/generate` and outcome `unavailable`, lost response as `uncertain`) and `RoutingTextGeneration.opencodeV2.recovery.test.ts` (V2 dispatch uncertainty survives a coordinator restart without a new attempt, budget renewal or commit). Their only legacy links, the `opencodeServerManager` argument and its type import, were removed. They stay out of the generated parallel unit list and run in the serial project, as before.
- `MetadataTextGeneration.ts` no longer qualifies `opencode` for exact metadata dispatch, so a historical selection with stale enabled settings is refused at the qualification gate (`unavailable`, "This provider has not qualified exact metadata dispatch."), before the fence or any generator; `RoutingTextGeneration.opencodeLegacy.test.ts` covers it.
- Claude: a failed bridge setup step now interrupts the forked MCP delivery probe (`Adapter.session.mcpDelivery.ts`), and the probe receives the interruption `AbortSignal`, which `claudeMcpDelivery` passes to the `--version` subprocess. Tests cover a rejecting probe (start fails, the orchestration bridge is cleaned up) and a pending probe aborted when remote workspace bridge setup fails.
- Corrected the handoff note on `standardwebhooks` (still in the graph at 1.4.2 through `@anthropic-ai/sdk`, with its own `LICENSE`), stated which graph the component table describes, and marked the 39 `bundled` and 127 `package` counts as from the 17 November build (no local notices data to recount them from).
