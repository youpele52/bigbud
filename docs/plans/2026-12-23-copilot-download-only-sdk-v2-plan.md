# Copilot download-only releases and SDK v2 migration

**Date:** 23 December, 2026
**Created:** 2026-12-23 (Europe/Berlin)
**Last modified:** 2026-12-23, Phase 2 implementation notes added (Europe/Berlin)
**Status:** Proposed. Readiness: ready for implementation. Phase 2 depends on the recorded Phase 0 gate outcomes, and each gate has a pre-decided path.
**Owner:** Implementing agent (planner: Claude Code)
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected branch / commit:** `dev` @ `2dd59f4e87f06b70973ac3cb8a4e3bd7346bc017`
**Initial worktree state:** 84 unrelated modified/deleted paths from other work; none under the Copilot provider, runtime, packaging or desktop-artifact paths named here. Leave them alone.

## Summary

bigbud must stop shipping any Copilot program inside the desktop app. People who use Copilot download it once from Settings (or reuse a compatible install), and everyone else downloads nothing. The work happens in two separately shipped releases:

1. **Phase 1, the slim release.** Turn on the existing slim packaging while still on SDK v1. Before that, close the compatibility gaps that slim exposes.
2. **Phase 2, the SDK v2 release.** Move from the deprecated `@github/copilot-sdk` 1.0.28 to `@microsoft/copilot-sdk` 2.x. Copilot keeps running as a separate, downloaded program, and neither the CLI nor the v2 native runtime goes into the app.

## Related Work

- Previous plan (implemented, defines slim/bridge, managed runtime, onboarding): `/Users/youpele/DevWorld/bigbud/docs/plans/2026-11-01-optional-copilot-runtime.md`
- Isolated Copilot route qualification (pins CLI 1.0.69): `/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-19-cross-workspace-thread-access-plan.md`, `/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-20-cross-workspace-all-platforms-addendum.md`
- The research thread "Explore lighter GitHub Copilot integration", delegated from "Audit Dead Code and App Size". There is no bigbud note or Kanban card. Open question 1 asks whether one should be created.
- External sources:
  - v2 breaking changes: https://github.com/microsoft/copilot-sdk/blob/main/docs/v2-breaking-changes.md
  - In-process runtime: https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/in-process-runtime.md
  - Own runtime binary: https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/local-cli.md
  - CLI command reference: https://github.com/github/docs/blob/main/content/copilot/reference/copilot-cli-reference/cli-command-reference.md
  - npm metadata for `@github/copilot-sdk`, `@microsoft/copilot-sdk`, `@github/copilot-<target>`

## Problem

Documented facts (checked 2026-12-23):

- The installed v0.4.3 app (bridge mode) carries `@github/copilot-darwin-arm64` 1.0.105, about 174 MB, inside `/Applications/bigbud.app/Contents/Resources/server/_modules/@github/`. The lightweight SDK is about 1.4 MB.
- npm marks `@github/copilot-sdk` as deprecated: "migrate to @microsoft/copilot-sdk". The last v1 release is 1.0.34, which pairs with CLI 1.0.112. v2 latest is 2.0.16 (2026-12-18), which pairs with CLI 1.0.129.
- **Protocol is a hard cutover.**
  - v1 1.0.28 has `MIN_PROTOCOL_VERSION = 3` and SDK protocol 3. v2 2.0.16 has `MIN_PROTOCOL_VERSION = 4` and SDK protocol 4 (`dist/client.js`, `dist/sdkProtocolVersion.js`).
  - A CLI that reports the other protocol fails `start()` with "SDK protocol version mismatch".
  - _Inference:_ CLI ≥ 1.0.113 (the first v2 pairing) reports protocol 4, so it already breaks today's v1 bigbud when found on PATH or configured. Phase 0 verifies this.
- **v2 defaults to loading a native runtime in process.** That runtime comes from the optional dependency `@microsoft/copilot-sdk-<target>`. For darwin-arm64 2.0.16 it measures 107,025,410 bytes compressed and 271,932,749 bytes unpacked.
  - Spawned stdio remains supported: `RuntimeConnection.forSpawnedStdio({ path, args, env, workingDirectory })`.
  - v2 `startCLIServer` launches `path` with `--headless --no-auto-update [--log-level] --stdio`, the same flags as v1 (`dist/client.js:3796-3870`). It runs `.js` loaders through Node.
- **The CLI keeps growing.** For darwin-arm64, 1.0.105 measures 120,320,932 bytes compressed and 181,877,378 unpacked; 1.0.129 measures 173,759,084 compressed and 235,562,152 unpacked. Win32-x64 1.0.129 is 161 MB compressed and linux-x64 1.0.129 is 190 MB compressed.
- **The CLI licence** (`LICENSE.md` in each `@github/copilot-<target>` package) permits unmodified redistribution as part of an application with added functionality, with the licence included. The SDK and its platform packages are MIT.
- **Slim mode is implemented but never enabled.** `BIGBUD_COPILOT_RUNTIME_MODE` defaults to `bridge` (`/Users/youpele/DevWorld/bigbud/apps/desktop/scripts/copilotRuntimePackaging.cjs:6-10`), and nothing in `.github/workflows/` sets `slim`.
- **The managed runtime never updates by itself.** `copilotRuntimeRequest` only downloads on explicit `install`/`update` (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Copilot/Runtime.service.ts:33-69`). Discovery treats any executable that answers `--version` as available, with no protocol check (`/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Copilot/Runtime.discovery.ts:93-162`).

Who is affected:

- **All desktop users** download and store about 174 MB they may never use.
- **Copilot users** with a newer CLI on PATH, or with a managed copy that doesn't match the SDK, get start failures instead of a clear "update Copilot" path.

## Goals

- Release desktop artifacts contain no Copilot CLI and no SDK native runtime, on every release target.
- Copilot users get a working runtime through an explicit download, or by reusing a compatible existing install, with a clear message when an install is incompatible.
- bigbud runs on a supported, non-deprecated SDK (`@microsoft/copilot-sdk` 2.x) with all current Copilot features preserved.
- Rolling back a release never leaves users with a runtime the older app cannot use.

## Non-Goals

- In-process (`forInProcess`) hosting. It is rejected because it adds about 107 MB of download, a runtime crash would take down the app, it complicates macOS library validation, and it would replace the working download pipeline.
- ACP (`copilot --acp`, public preview) or any HTTP/cloud integration.
- Removing the SDK-native runtime from the remote backend graph. The graph keeps its current model and only receives the package rename (see Phase 2, step 11). Moving remote hosts to download-only is a separate follow-up.
- Changing Pi, cua-driver, other providers, or app-updater behaviour.
- Silent or automatic downloads. The settled policy from the previous plan stands: only explicit install, update or retry actions download bytes.
- Forcing a bridge detour for users who skipped bridge releases. This was accepted earlier; they may need to install Copilot again.

## Current State

All paths are under `/Users/youpele/DevWorld/bigbud`.

**Client construction (four sites):**

| Site                                                                                                               | Options used today                                                                                              | Notes                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main: `apps/server/src/provider/Layers/Copilot/Adapter.types.cli.ts:118-142` via `Runtime.client.ts:9-38`          | `connection: RuntimeConnection.forStdio({path,args,env?})`, `workingDirectory`, `sessionFs`, `logLevel:"error"` | If nothing resolves, no `connection` is passed, so the SDK falls back to its default (`Adapter.types.cli.ts:113-116,136-137`). Callers: `Adapter.session.start.ts:176-187`, `Provider.ts:187-188`, `apps/server/src/git/Layers/ProviderNativeThreadTitleGeneration.ts:50-54` |
| Isolated private Copilot: `Adapter.destination.sandbox.ts:92-107`                                                  | `mode:"empty"`, `forStdio`, `workingDirectory`, `baseDirectory`, `useLoggedInUser:false`, `logLevel`            | Requires `status.version === "1.0.69"` and `protocolVersion === 3` (`Adapter.destination.linux.ts:8`, `sandbox.ts:106`)                                                                                                                                                      |
| Metadata identity probe: `apps/server/src/orchestration/Layers/ThreadMetadataGeneration.copilotIdentity.ts:88-112` | `forStdio`, `mode:"empty"`, `workingDirectory`, `sessionFs`, `logLevel:"none"`                                  | Uses `getAuthStatus`, `forceStop`                                                                                                                                                                                                                                            |
| Test smoke: `Runtime.sdk.test.ts:43-52`                                                                            | `forStdio({path})`                                                                                              | Its fake runtime reports `protocolVersion: 3`                                                                                                                                                                                                                                |

**Session options used:**

- **Main session** (`Adapter.session.config.ts:23-186`): `model`, `reasoningEffort`, `workingDirectory`, `streaming:true`, `systemMessage` (append), `onPermissionRequest`, `onUserInputRequest`, plus override-supplied `tools`, `excludedTools`, `mcpServers`, `createSessionFsProvider`.
- **Resume** (`Adapter.session.start.ts:250`) uses the same options.
- **Title and summary generation** (`ProviderNativeThreadTitleGeneration.ts:62-89`): `availableTools:[]`, `streaming:false`, `systemMessage` (replace), `sendAndWait`.
- **Private one-shot turn** (`Adapter.destination.turn.ts:55-78`): singular `provider:{type:"openai",…}`, `availableTools`, `enableConfigDiscovery`, `enableFileHooks`, `enableHostGitOperations`, `enableSessionStore`, `enableSkills`, `enableOnDemandInstructionDiscovery`, `infiniteSessions`, `defineTool`.
- **Remote workspace overrides** (`CopilotRemoteWorkspaceBridge.ts:110-128`): `createSessionFsProvider`, `excludedTools`, an overriding `bash` tool, and `systemMessage`.

**Session, client and event APIs:**

- Session methods: `send` (with modes `enqueue` and `immediate` for steering, and blob attachments), `setModel`, `abort`, `disconnect`, `on`, `rpc.mode.set` and `rpc.mode.get`.
- Client methods: `createSession`, `resumeSession`, `start`, `getStatus`, `getAuthStatus`, `listModels` (`ModelInfo` in `Provider.ts:92-147`), `stop`, `forceStop`.
- A "session not found" error is detected by matching the message text (`Adapter.types.ts:119-121`).
- Events are consumed in `Adapter.mapEvent.ts`, `Adapter.mapEvent.subagents.ts`, `Adapter.ts:140-197` and `Adapter.destination.fence.ts:71-182`.

**Runtime resolution** (`Adapter.types.cli.ts:37-116`), in order:

1. configured path, or `COPILOT_CLI_PATH`
2. the managed runtime, read through the `current` pointer (`packages/shared/src/copilotRuntime.paths.ts:47`)
3. under Electron only: the bundled `@github/copilot-<target>`. If that fails, `copilot` on PATH, then the SDK-native `copilot-runtime` (`Runtime.executable.ts:37-53`), then a missing-runtime error.
4. outside Electron: `copilot` on PATH. Otherwise it returns `undefined` and no `connection` is passed. v1's `resolveDefaultConnection` then spawns the SDK's own bundled runtime over stdio (v1 `dist/client.js:366-371`).

Remote hosts and `bun dev:server` rely on case 4. The remote graph ships the SDK runtime (`apps/server/src/provider-provisioning/recipes/copilot.ts:43`).

The SDK-native fallback also appears in discovery (`Runtime.discovery.ts:93-115`).

Other readers of the managed `current` pointer:

- `Runtime.discovery.ts:131` (version)
- `apps/server/src/maintenance/health.ts:16-41`
- `apps/server/src/maintenance/inventory.ts:120-142`

Code that depends on the managed layout (`package/copilot` plus `package.json` beside it):

- `packages/shared/src/copilotRuntime.paths.ts:79-80`
- `Runtime.discovery.ts:142-147`
- `Runtime.executable.ts:62-73`
- `apps/server/src/maintenance/health.ts`
- `packages/shared/src/copilotRuntime.storage.ts`
- `packages/shared/src/copilotRuntime.bridge.ts`

The maintenance tool's update offer for external installs:

- `crates/bigbud-maintenance/src/vendor/discover.rs:192-194` and `vendor/offer.rs:62` offer the npm `latest` of `@github/copilot`.
- The offer reaches the UI through `apps/server/src/maintenance/external.ts:140-185` (`p.available`) and the `MaintenanceProgram` contract in `packages/contracts/src/server/maintenance.ts:80-100`.
- It is shown in `apps/web/src/components/maintenance/MaintenanceProgramRow.tsx`, `MaintenanceProgramDetails.tsx` and `MaintenanceApprovalDialog.tsx`.

**Pins:**

- `apps/server/src/provider/Layers/Copilot/Runtime.release.ts:1-96` holds CLI 1.0.105 and SDK 1.0.28, with SHA-512, unpacked and archive bytes for 8 targets.
- `Runtime.release.test.ts:46-57` enforces the pairing with `apps/server/package.json:47-48`.
- `apps/server/src/provider-provisioning/recipes/copilot.ts:49-79` reuses the same pins for remote hosts.

**Packaging:**

- `scripts/lib/desktop-artifact/build.runtime.ts:15-37`, `scripts/lib/desktop-artifact/build.ts:200-279`, `scripts/lib/desktop-artifact/serverRuntimeDependencies.ts:89-133` and `scripts/lib/desktop-artifact/copilotRuntime.ts:12-26` stage the runtime packages.
- `apps/desktop/scripts/copilotRuntimePackaging.cjs` only walks directories named `@github` (`:48-56`) and requires `@github/copilot-sdk/package.json` (`:119-120`).
- `packages/shared/src/copilotRuntime.bridge.ts:78-104` handles bridge preservation for `@github/copilot-<target>`.
- `apps/server/tsdown.config.ts:6-7,20-21` keeps both packages external.

**Remote backend graph:**

- `scripts/remote-backend-graph/package.json:9` (+ lockfile) vendors `@github/copilot-sdk` 1.0.28 and its linux native packages.
- `scripts/build-remote-backend-graph.policy.data.ts:38-47` stores SHA-256 hashes of `Runtime.executable.ts` and `Adapter.types.cli.ts`, so editing either file changes those hashes. Lines 151 and 160-166 declare the native addon path.
- `scripts/build-remote-backend-graph.externals.ts:174-178` prunes the other architecture.
- Licence material is in `scripts/remote-backend-graph/licenses/`.

**Other references:**

- `apps/server/src/provider/Layers/Copilot/copilotSdk.lazy.ts:3,18-19`
- `apps/server/src/provider/optionalSdk.bootstrap.test.ts`
- `scripts/lib/sleep-wake-probe.sources.ts:268`
- `apps/server/src/provider/providerSubagents.capabilities.ts:129`
- `AGENTS.md:111` and the Providers section of `CLAUDE.md`
- `.github/workflows/macos-workspace-qualification.yml:37,82` pins `COPILOT_VERSION: 1.0.69` and installs `@github/copilot`. The package name is unchanged.
- The SDK is also imported by `apps/server/src/orchestration-tools/copilot*.ts`, `apps/server/src/remote-workspace-bridge/remoteWorkspaceSessionFsBridge{,.handler,.ownerEntries,.ownerProvider}.ts` and `apps/server/src/provider-provisioning/recipes/copilot.ts:43,53`.
- Mode names are in `Provider.modes.ts:4` and `Adapter.destination.fence.ts:21`, verified against CLI 1.0.69 and SDK 1.0.28.
- Packaging also involves `scripts/lib/desktop-artifact/resources.ts:232-233` (`asarUnpack` for `@github/copilot/prebuilds/**`), `serverRuntimeDependencies.ts` and `build.ts:268`.
- `crates/bigbud-maintenance/src/{packages,vendor}/*.rs` looks up `@github/copilot`. Its name is unchanged.

**Correction to earlier research:** auto-update is _not_ a gap. Both v1 and v2 pass `--no-auto-update` when they spawn the CLI.

## Phases

### Phase 0: Verification spikes (no repository changes)

**Goal:** prove the facts that Phase 1 and Phase 2 depend on. Work only in a fresh temporary directory outside the repo, with a throwaway `COPILOT_HOME`, and never with the user's Copilot account unless the user runs the step themselves.

1. **Protocol by CLI version.** With the v1 SDK 1.0.28 and the v2 SDK at the target version, spawn `@github/copilot-<host>` 1.0.105, 1.0.112, 1.0.113 and the v2-paired version through spawned stdio. Record `getStatus().protocolVersion` and the start outcome. `getStatus` needs no sign-in; if it does, record that and use the start error text instead.
2. **The standalone CLI works under v2 spawned stdio.** Confirm that `RuntimeConnection.forSpawnedStdio({ path: <extracted @github/copilot-<host>/copilot> })` with the v2 SDK starts, pings and reports protocol 4.
   - **Gate A.** If it fails, switch the managed download artifact to the official release asset `github-copilot-<version>-<target>.tgz` from `github/copilot-cli` releases, with `prebuilds/<target>/copilot-runtime` as the path. Extract the whole package and keep its layout, as `local-cli.md` requires.
   - Update `Runtime.release.ts`, `Runtime.archive.ts` (fixed-member extraction becomes a layout-preserving allowlist with the same path, link and size checks) and `Runtime.download.ts` (allowed origin `https://github.com`, with redirects to GitHub's release CDN).
   - Also update every consumer of the managed layout listed in Current State, so each one resolves the executable through a single helper in `packages/shared/src/copilotRuntime.paths.ts` instead of assuming `package/copilot`. Add tests for that helper.
   - This fallback is pre-decided; do not reopen it.
3. **Session continuity (user-run, because it needs a signed-in Copilot account).** With a throwaway `COPILOT_HOME`, create a session with the 1.0.105 runtime under v1, then resume it with the v2 runtime under v2. Docs state that persisted session format is unchanged.
   - **Gate B.** If resume fails, Phase 2 must make sure old threads fail gracefully: the existing "session not found" handling renews the session. Record the observed error text.
4. **Defaults that differ.** Read the v1 1.0.28 and v2 `types.d.ts` and `client.js` to get the effective defaults of `infiniteSessions`, `streaming` and the omitted `onPermissionRequest`. The v2 doc says `state.infiniteSessions` is enabled by default and `events.streaming` defaults to false.

**Exit:** record the results as a dated appendix in this plan. Gate A and Gate B outcomes are binary, and each has a pre-decided path.

### Phase 1: Slim release on SDK v1

**Dependencies:** Phase 0 step 1. A bridge release has already shipped (installed v0.4.3 is bridge).

1. **Detect incompatible runtimes.**
   - In `apps/server/src/provider/Layers/Copilot/Provider.ts` (`checkCopilotProviderStatus`, around lines 220-260), classify a `start()` failure whose message contains `SDK protocol version mismatch` as a distinct `incompatible` diagnostic. Keep the discovered path and version.
   - **Plumbing:** `checkCopilotProviderStatus` doesn't see the resolved executable today. Have `createLeasedCopilotClient` (`Runtime.client.ts`) return the `CopilotRuntimeInvocation` it resolved, through `makeCopilotClientOptions` in `Adapter.types.cli.ts`, alongside the client. The health check can then key the result by path.
   - Add an optional `compatibility: "compatible" | "incompatible" | "unknown"` field to `CopilotRuntimeState` in `packages/contracts/src/server/copilotRuntime.ts`. Old clients ignore it.
   - The same mismatch can also surface when a session starts, before any health check has run: `Adapter.session.start.ts`, title generation, and the metadata identity probe. Map it to a clear thread or provider error: "This Copilot version doesn't work with this version of bigbud. Open Settings → Providers → GitHub Copilot to fix it." It must not show as a raw protocol message.
   - Store the classification in a small in-memory cache keyed by resolved executable path and file stamp. Follow the same pattern as `probes` in `Runtime.discovery.ts:15-31`, and use the same 32-entry bound.
   - `copilotRuntimeRequest` in `Runtime.service.ts` reads the cache when building the state. With no entry, the value is `unknown`, which the UI treats like `compatible`, so behaviour is unchanged until a health check has run.
   - Don't add a hard-coded version range. The SDK's own negotiation is the source of truth.
2. **Handle incompatible runtimes in the UI without new prompts.**
   - In `apps/web/src/components/settings/CopilotRuntimeSettings.tsx`, show "Copilot <version> at <path> doesn't work with this version of bigbud", using amber per the UI conventions.
   - Offer the existing explicit **Install** action (or **Update** when managed). For a configured path, also offer the existing clear-custom-path action.
     - Corrected during implementation: a custom path saved in settings takes precedence over both `COPILOT_CLI_PATH` and the managed copy (`Adapter.types.cli.ts:58-61`), so Install/Update cannot fix an incompatible saved path. In that case hide Install/Update, keep **Clear custom path**, and say: "Clear the custom path to use bigbud's managed Copilot."
   - When the incompatible path comes from the `COPILOT_CLI_PATH` environment variable, the UI cannot clear it. Say so: "This path comes from the COPILOT_CLI_PATH environment variable. Remove it from your environment, then restart bigbud."
     - Corrected during implementation: `COPILOT_CLI_PATH` takes precedence over the managed copy (`Adapter.types.cli.ts:57-60`), so installing managed Copilot does not fix this case.
   - **Routing from chat:**
     - `apps/web/src/components/chat/provider/copilotRuntime.guard.ts` is a plain async function with no router access. Add an optional `openSettings?: () => void` parameter.
     - Each caller passes a callback that runs `navigate({ to: "/settings/providers", search: { providers: ["copilot"] } })`. The callers are `ChatView.sendTurn.actions.chat.ts:34` and `ProviderModelPicker.tsx:25`. Reuse the pattern in `apps/web/src/components/ProviderRecoveryToastCoordinator.tsx:32-35`.
       - Corrected during implementation: the typed `to`/`search` form fails the mobile-web typecheck, because mobile web registers its own router without the settings route. The callback navigates by `href` via `providerSettingsHref` in `copilotRuntime.settingsNavigation.ts` (shared with the OpenCode setup item) and is undefined when the router has no settings route.
     - When `status.available && status.compatibility === "incompatible"`, the guard returns `false` and shows an amber `warning` toast: "This Copilot version doesn't work with bigbud". When `openSettings` is supplied, the toast has an **Open Copilot settings** action that calls it. Without a callback (mobile web), the toast has no action.
     - **Avoid duplicate toasts.** The incompatible provider error can also reach `ProviderRecoveryToastCoordinator`. Make the provider probe report the incompatible state as its own message ("This Copilot version doesn't work with this version of bigbud. Open Settings → Providers → GitHub Copilot to fix it."). The guard toast must use the same title and description, so a user never sees two different toasts for the same cause. Verify with a browser test that only one Copilot toast is visible after a blocked send.
   - **Model picker.** The picker decides whether to show the Copilot setup item from the provider snapshot (`ProviderModelPicker.providerMenu.tsx:79-81` reads `liveProvider.installed`, and `ProviderModelPicker.modelList.tsx:117-118` reads `unavailableMessage`), not from the runtime state.
     - Read the runtime state through `useCopilotRuntime()` (`apps/web/src/hooks/useCopilotRuntime.ts`) in `providerMenu.tsx` and `modelList.tsx`.
     - When `compatibility === "incompatible"`, render `CopilotSetupMenuItem` (`ProviderModelPicker.copilotSetup.tsx`) labelled "Fix Copilot setup", with an `onSelect` prop that calls the same `openSettings` navigation instead of `requestCopilotSetup`.
     - `requestCopilotSetup()` and the onboarding modal stay missing-only, as previously settled.
   - **Tests:** - extend `ChatView.sendTurn.copilot.test.ts`: no composer reset, thread or turn mutation when incompatible - add `copilotRuntime.guard.test.ts` beside the guard, covering the toast with and without `openSettings` - add `ProviderModelPicker.copilotSetup.browser.tsx`: the incompatible label and click navigation, plus the unchanged missing case
     1b. **Re-review the remote graph loader hash.**
   - `scripts/build-remote-backend-graph.policy.ts:6-8` pins the SHA-256 of reviewed loader regions. `Adapter.types.cli.ts` (`policy.data.ts:43-47`) is one of them, and so is `Runtime.executable.ts` if Phase 1 touches it. Any edit fails the remote graph's loader policy until it is re-reviewed.
   - Update the hash and its `reason` text for every pinned file Phase 1 edits.
   - The hash covers the bundled region text, so recomputing it needs a remote graph build. That is a broader check: ask the user for approval before running it.
   - Phase 1 tests: `bun run --cwd scripts vitest run build-remote-backend-graph.policy.test.ts build-remote-backend-graph.vendored.test.ts`.
3. **Make the managed copy follow the app's own pin.**
   - Add a `preferredVersion` parameter to the managed-runtime reader in `packages/shared/src/copilotRuntime.paths.ts`. `packages/shared` cannot import the server's `COPILOT_RUNTIME_VERSION`, so callers pass it in.
   - When a marked version directory equal to `preferredVersion` exists for the host target, return it. Otherwise return `current`.
   - Update every reader to pass the pin and use the returned record: `Adapter.types.cli.ts`, `Runtime.discovery.ts:131`, `apps/server/src/maintenance/health.ts:16-41` and `apps/server/src/maintenance/inventory.ts:120-142`.
   - Add cases to `Runtime.paths.test.ts`, `Runtime.service.test.ts` and `apps/server/src/maintenance/health.test.ts`.
   - This makes rollback to the Phase 1 app safe once Phase 2 has moved `current` to a protocol-4 version.
   - Rolling back to an app older than Phase 1, such as the v0.4.3 bridge build, still reads `current` and is unsupported. Such an app shows the start error, and the user can reinstall from that app's Settings.
   - Managed uninstall and lease semantics are unchanged.
     3a. **Warn before maintenance updates a user's own Copilot** (user decision, 2026-12-23: keep the offer, warn first).
   - In `apps/server/src/maintenance/external.ts`, when the program is Copilot and the offered version differs from `COPILOT_RUNTIME_VERSION`, set a new optional `compatibilityNote` on the `MaintenanceProgram` contract (`packages/contracts/src/server/maintenance.ts:80-100`). The comparison is against the app's own pin, not a version range.
   - The text: "bigbud is tested with Copilot <pin>. Copilot <offered> may not work inside bigbud until bigbud updates. bigbud's own managed Copilot isn't affected."
   - Render it in amber through one new small component, `apps/web/src/components/maintenance/MaintenanceCompatibilityNote.tsx`. Reuse it in `MaintenanceProgramRow.tsx` (already 369 lines; keep it at or under 400), `MaintenanceProgramDetails.tsx` and, before confirming, `MaintenanceApprovalDialog.tsx`.
   - The Rust maintenance crate is unchanged, and the offer and automatic-update consent behave exactly as before. The note is information only, and an automatic update can still proceed.
   - **Tests:** `apps/server/src/maintenance/external.test.ts` (the note appears only for Copilot, and only when the offered version differs from the pin), and a browser test for the note component in the row and the approval dialog.
   - `MaintenanceProgram` is a TypeScript interface (`maintenance.ts:79`), so the new field is a type-only change. The package typecheck covers it; no schema test applies.
4. **Enable slim in releases.**
   - Set `BIGBUD_COPILOT_RUNTIME_MODE=slim` on the `dist:desktop:artifact` steps in `.github/workflows/release-desktop-build.yml` (around lines 198 and 257).
   - Set the same variable on at least one artifact job in `.github/workflows/ci.yml` (around lines 550 and 587), so slim packaging is exercised before release.
   - Keep the script default as `bridge`, so local and dev builds behave as before.
5. **Update the user-facing changelog** (bigbud-changelog skill): GitHub Copilot is now a one-time download in Settings → Providers → GitHub Copilot, and existing installs are reused.

**Exit:** the slim artifacts on every release target contain no `@github/copilot*` runtime, and the afterPack guard passes. The manual matrix below passes.

### Phase 2: SDK v2 migration (a later, separate release)

**Dependencies:** Phase 1 shipped, and Phase 0 steps 2-4 complete with their gate outcomes recorded.

1. **Choose the pin.** At implementation time, use the latest stable `@microsoft/copilot-sdk` (2.0.16 when this plan was written) and its `copilotCliVersion` (1.0.129 at that time). Record both, and the date, in `Runtime.release.ts`.
2. **Update dependencies.**
   - In `apps/server/package.json`, replace `@github/copilot-sdk` with `@microsoft/copilot-sdk` (exact version) and set `@github/copilot` to the paired CLI. Update `bun.lock` with `bun install`.
   - Update `scripts/remote-backend-graph/package.json` and its `package-lock.json` the same way.
   - Do not add the `@microsoft/copilot-sdk-<target>` packages as direct dependencies.
3. **Change the SDK entry points.**
   - Update the module name in `copilotSdk.lazy.ts`, the externals in `apps/server/tsdown.config.ts`, `optionalSdk.bootstrap.test.ts`, `scripts/lib/sleep-wake-probe.sources.ts:268` and `providerSubagents.capabilities.ts:129`.
   - Change every import from `@github/copilot-sdk` to `@microsoft/copilot-sdk`. This covers every hit of `git grep -n "@github/copilot-sdk" -- apps packages scripts`, including the orchestration-tools, remote-workspace-bridge and provisioning-recipe files listed in Current State.
   - **Exit check:** that grep returns no code hits. Historical `docs/plans` and `docs/validation` files are exempt. `SessionConfig` becomes `CreateSessionOptions`, `ResumeSessionConfig` becomes `ResumeSessionOptions`, and `ModelInfo` becomes the generated `Model`. These names were verified in the 2.0.16 `index.d.ts` and `types.d.ts`.
4. **Construct clients explicitly, at all four sites.**
   - Use `runtime: RuntimeConnection.forSpawnedStdio({ path, args, env, workingDirectory })` and an explicit `mode`: `"coding-agent"` for the main client and title generation, `"empty"` for the isolated client and the identity probe.
   - Move `logLevel` to `observability.logLevel`, `useLoggedInUser` to `github.useLoggedInUser`, and `baseDirectory` onto the spawned connection. `sessionFs` stays at the root.
   - **Never omit `runtime`.** Without it, v2 silently tries in-process hosting, and `COPILOT_SDK_DEFAULT_CONNECTION` could change behaviour.
   - **Preserve server-only and remote behaviour explicitly.** In the non-Electron branch of `resolveCopilotRuntimeInvocation` (`Adapter.types.cli.ts:113-116`), after the PATH lookup, fall back to `sdkCopilotExecutable(target)` (`Runtime.executable.ts`) with source `"sdk"`, and spawn it over stdio. This reproduces what v1 does today when no connection is passed.
   - Only when that also fails, return the existing missing-runtime error.
   - Desktop slim artifacts prune the SDK platform packages, so in Electron this fallback finds nothing and the missing-runtime path applies, as today.
   - Add `Adapter.types.cli.test.ts` cases for the non-Electron fallback order, and check that `RuntimeConnection.forInProcess` is never used: `git grep -n "forInProcess\|forDefault" -- apps` returns nothing.
5. **Restructure session options**, following the v2 table, at every site in Current State.
   - The renames: `reasoningEffort` → `inference.reasoningEffort`; `tools`/`availableTools`/`excludedTools` → `tools.definitions`/`tools.availableTools`/`tools.excludedTools`; `onPermissionRequest` → `permissions.onRequest`; `onUserInputRequest` → `interaction.onUserInputRequest`; `streaming` → `events.streaming`; `mcpServers` → `mcp.servers`; `createSessionFsProvider` → `state.createSessionFsProvider`; `infiniteSessions` → `state.infiniteSessions`; `enableSkills` → `skills.enabled`; `enableFileHooks` → `hooks.enableRepositoryHooks`; `enableSessionStore` → `state.enableCrossSessionStore`; `enableOnDemandInstructionDiscovery` → `instructions.onDemandDiscovery`; `enableHostGitOperations` → `git.enableHostGitOperations`.
   - `enableConfigDiscovery` stays a top-level option in v2 (`types.d.ts`), so leave it unchanged.
   - In the private turn, the singular `provider` becomes `inference.providers` (`NamedProviderConfig`) plus `inference.models` (`ProviderModelConfig`).
   - **Set every default that changed explicitly:**
     - `events.streaming: true` for the main session and `false` for title generation.
     - `permissions.onRequest` always supplied. In v2, omitting it leaves requests pending.
     - `state.infiniteSessions` set to the v1 effective value recorded in Phase 0 step 4.
   - Resume must re-supply callbacks and tools. v2's `resumeSession` creates a new handle and does not copy callback registrations.
6. **Error semantics.**
   - `session.abort` and `delete` now throw JSON-RPC errors on failure. Wrap `abort` in `Adapter.session.ts:174` so a failed abort follows the existing stop path.
   - Re-verify the "session not found" text match in `Adapter.types.ts:119-121` against the v2 runtime, and adjust the matcher only if the Phase 0 evidence shows different text.
7. **Re-verify the event contract.** Confirm that every event type and field consumed in `Adapter.mapEvent.ts`, `Adapter.mapEvent.subagents.ts`, `Adapter.ts` and `Adapter.destination.fence.ts` exists in the v2 `dist/generated/session-events.d.ts`. Also confirm the permission request and result shapes (`Adapter.types.approval.ts`).
   - Also confirm the `session.rpc.mode.set`/`get` methods and the mode names `interactive`, `plan` and `autopilot` (`Provider.modes.ts:4`, `Adapter.destination.fence.ts:21`) against the v2 `dist/generated/rpc.d.ts`. Update the comments that cite 1.0.69 or protocol 3.
   - v2 adds `approvalPolicy` fields. Keep the current behaviour: full-access auto-approve only when `!managedApprovalRequired`. Where available, prefer `approvalPolicy.hostAutoApprovalAllowed`; treat its absence as not allowed.
8. **Update the runtime pins.**
   - In `Runtime.release.ts`, set the new CLI version with the SHA-512, unpacked bytes and exact compressed bytes for all 8 targets from npm metadata. Fetch these when implementing; never at runtime.
   - Update the pairing in `Runtime.release.test.ts`, and the recipe URL test in `apps/server/src/provider-provisioning/recipes/index.test.ts:91`.
   - If Gate A switched the artifact, apply the Gate A changes here.
9. **Update-required flow: reuse Phase 1, add no new UI.** After the upgrade, a managed 1.0.105 copy (including bridge-preserved copies) is incompatible.
   - Phase 1's `incompatible` state already shows **Update (<pin>)** in Settings, and the model picker and send guards route chat to Settings before any turn is created.
   - Add a focused test proving a managed copy of the previous pin is reported as `incompatible` and that **Update** installs the new pin side by side.
   - Still no automatic download, and no new prompt.
   - Earlier versions are kept side by side, as now, so the previous app version can still find its own pin (Phase 1, step 3).
10. **Packaging guard for the new scope.**
    - In `apps/desktop/scripts/copilotRuntimePackaging.cjs`, walk `@microsoft` as well as `@github`. Exclude `@microsoft/copilot-sdk-*` in every mode. Require `@microsoft/copilot-sdk/package.json` instead of the `@github` SDK, and fail if `@github/copilot-sdk` is still present.
    - Mirror the change in `scripts/lib/desktop-artifact/build.runtime.ts` (external package list) and `scripts/lib/desktop-artifact/copilotRuntime.test.ts`.
    - `@github/copilot` handling (bridge only) is unchanged.
11. **Remote backend graph: same model, new packages.** Remote hosts keep spawning the SDK's own runtime (Non-Goals).
    - In `Runtime.executable.ts:37-55`, resolve `@microsoft/copilot-sdk-${target}` and update the regex.
    - Update `scripts/build-remote-backend-graph.policy.data.ts`: new SHA-256 hashes for the edited loader files, the native addon path `node_modules/@microsoft/copilot-sdk-linux-${npm}/prebuilds/linux-${npm}/runtime.node`, and the absent-package entries.
    - **Re-review the `reviewedDynamicLoaders` policy for the new SDK code.** v2 changes its dependencies: `koffi` goes from 3.2.1 to 3.3.8, `lossless-json` 4.3.3 is new, `vscode-jsonrpc` goes from 8.2.1 to 10.0.0, and `zod` goes from 4.3.6 to 4.6.7. Update the graph's licence material under `scripts/remote-backend-graph/licenses/` and `manifest.json` to match, including the koffi native licence entries.
    - Update `scripts/build-remote-backend-graph.externals.ts:174-178` and `scripts/build-remote-backend-graph.vendored.test.ts:126-151`.
    - Rename the package and update its description in `apps/server/src/provider-provisioning/recipes/copilot.ts:43,53`.
    - Confirm that the v2 linux platform package still contains `prebuilds/linux-<arch>/copilot-runtime` beside `runtime.node`. It is present for darwin-arm64 in 2.0.16.
12. **Requalify the isolated private Copilot route.**
    - Update `Adapter.destination.linux.ts:8` (`isolatedCopilotVersion`), the `protocolVersion` check in `Adapter.destination.sandbox.ts:106` (paired CLI, protocol 4), and `COPILOT_VERSION` in `.github/workflows/macos-workspace-qualification.yml:37`.
    - Rerun the qualification steps from the cross-workspace plans on every platform they cover.
    - Until requalified, the route keeps failing closed with its existing error. Do not loosen the version check.
13. **Documentation.**
    - Update `AGENTS.md:111` and the Providers section of `CLAUDE.md` (Copilot via `@microsoft/copilot-sdk`, spawned runtime) and add a changelog entry.
    - Update the 2026-11-01 plan's evidence notes only by appending a pointer to this plan.

**Exit:** no `@github/copilot-sdk` imports remain, and all focused checks are green. The manual matrix passes on Phase 2 artifacts, and the artifacts contain neither `@github/copilot-<target>` nor `@microsoft/copilot-sdk-<target>`.

## Risks And Decision Gates

- **Gate A** (standalone CLI under v2 spawned stdio) and **Gate B** (resuming v1-created sessions) are defined in Phase 0, each with a pre-decided path.
- **Protocol cutover.** Every v1 runtime stops working the moment the Phase 2 app starts.
  - Mitigation: Phase 1's incompatibility state ships first, and Phase 2 step 9 adds the update flow.
  - _Inference to verify:_ users with CLI ≥ 1.0.113 on PATH are already broken today. Phase 1 turns that into a clear message.
- **Rollback.**
  - Phase 1 rollback: re-run the release with bridge (unset the variable). Managed installs persist.
  - Phase 2 rollback: the previous slim app finds its own pinned managed version (Phase 1, step 3). If the user only ever installed the v2-paired runtime, the old app shows the incompatible state and offers its own explicit install.
  - Sessions created by the v2 runtime may not resume under v1. They fall back to the existing renew path.
  - Rolling back to apps older than Phase 1 (they read `current`) is unsupported. They show a start error, and the user can reinstall from that app's Settings.
- **Maintenance updates.** The note added in Phase 1 step 3a is information only. A user who has enabled automatic updates for their own Copilot can still move it past bigbud's pin, and Phase 1's incompatible state then explains the result.
- **Before the first health check** (`compatibility: "unknown"`), the first turn can still hit the mismatch. Phase 1 step 1 maps that error to a clear message.
- **First-run cost.** Copilot users download 120-190 MB depending on platform and CLI version. The CLI also self-extracts on first launch: 378 MB was measured on one Mac for managed plus vendor cache. State the download size in the Settings button using `archiveBytes`; this already exists.
- **Upstream churn.** v2 ships near-daily previews. Pin exact stable versions only, and treat bumps as explicit work.
- **Hard-coded scope assumptions.** Missing an `@github` reference could re-bundle a 270 MB runtime. The packaging guard in Phase 2 step 10 fails the build instead.
- **Isolated route.** It stays unavailable until requalified, which is acceptable because it fails closed.

## Testing And Validation

Follow `AGENTS.md`:

- Run focused checks only. Never run `bun test`.
- Ask before any full-suite or workspace-wide command.
- Use explicit file paths for `oxfmt` and `oxlint`.
- Every touched code file must stay at or under 400 lines.

Before running tests in agent shells, unset `ELECTRON_RUN_AS_NODE` and the `BIGBUD_*` variables.

**Phase 1 focused tests (add or extend):**

```sh
bun run --cwd apps/server vitest run src/provider/Layers/Copilot/Provider.initialSnapshot.test.ts src/provider/Layers/Copilot/Runtime.service.test.ts src/provider/Layers/Copilot/Runtime.paths.test.ts src/provider/Layers/Copilot/Adapter.types.cli.test.ts src/provider/Layers/Copilot/Runtime.client.test.ts src/provider/Layers/Copilot/Adapter.session.test.ts src/orchestration/Layers/ThreadMetadataGeneration.executionIdentity.copilot.test.ts
bun run --cwd packages/contracts vitest run src/server/copilotRuntime.test.ts
bun run --cwd apps/server vitest run src/maintenance/health.test.ts src/maintenance/external.test.ts
bun run --cwd packages/shared vitest run src/copilotRuntime.bridge.test.ts
bun run --cwd apps/web test src/components/chat/view/ChatView.sendTurn.copilot.test.ts src/components/chat/provider/copilotRuntime.guard.test.ts src/rpc/wsNativeApi.copilotRuntime.test.ts
bun run --cwd apps/web test:browser src/components/chat/provider/ProviderModelPicker.copilotSetup.browser.tsx src/components/sidebar/SidebarCopilotRuntime.browser.tsx
bun run --cwd scripts vitest run lib/desktop-artifact/copilotRuntime.test.ts build-remote-backend-graph.policy.test.ts build-remote-backend-graph.vendored.test.ts
```

- `copilotRuntime.guard.test.ts` and `ProviderModelPicker.copilotSetup.browser.tsx` are new.
- Add a browser test for `MaintenanceCompatibilityNote`, next to the existing `apps/web/src/components/maintenance/MaintenanceProgramUpdate.browser.tsx`.
- The slim afterPack guard is covered by `scripts/lib/desktop-artifact/copilotRuntime.test.ts`. `apps/desktop/src/backend/afterPack.shared.test.ts` does not test the Copilot guard, so it is not listed.

New cases:

- a protocol-mismatch start error maps to `incompatible`, and so does a session-start error
- an incompatible configured or PATH runtime shows the amber state and the warning toast, and does not open the onboarding modal
- the managed resolver prefers the pinned version directory over `current`, and maintenance health and inventory report that same record
- the maintenance offer for Copilot carries the note only when the offered version differs from the pin
- the slim staging fixture passes both the staging guard and the afterPack guard

**Phase 2 focused tests:**

- the whole Copilot family: `bun run --cwd apps/server vitest run src/provider/Layers/Copilot/`
- a **new** `src/git/Layers/ProviderNativeThreadTitleGeneration.copilot.test.ts`, modelled on the existing `.pi.test.ts`. The old Copilot test was deleted in `0e93e1d655c`, and v2 changes `events.streaming`, `systemMessage` and `permissions.onRequest` for this call site.
- `src/orchestration/Layers/ThreadMetadataGeneration.*copilot*`
- `src/orchestration-tools/copilot*`
- `src/remote-workspace-bridge/remoteWorkspaceSessionFsBridge.test.ts` and `remoteWorkspaceSessionFsBridge.ownerEntries.test.ts`. The `.production.native` test needs a native environment and runs only if the repository's convention allows it.
- `bun run --cwd apps/server vitest run src/maintenance/health.test.ts src/maintenance/external.test.ts`
- `src/provider-provisioning/recipes/index.test.ts`
- `src/provider/optionalSdk.bootstrap.test.ts`
- `bun run --cwd scripts vitest run build-remote-backend-graph.vendored.test.ts lib/desktop-artifact/`
- `bun run --cwd packages/shared vitest run src/copilotRuntime.bridge.test.ts`
- Update `Runtime.sdk.test.ts` so its fake runtime reports protocol 4, and add a case where protocol 3 is rejected.

**Typechecks** (configured per package):

```sh
bun run --cwd apps/server typecheck
bun run --cwd apps/web typecheck
bun run --cwd apps/desktop typecheck
bun run --cwd packages/contracts typecheck
bun run --cwd packages/shared typecheck
bun run --cwd scripts typecheck
```

**Manual matrix (Phase 1 and Phase 2 artifacts),** on every target in `.github/workflows/release-desktop-build.yml`. The user runs anything that needs their GitHub account.

1. **Clean machine, no Copilot:** the onboarding modal appears, install shows progress, cancel and retry work, then sign-in.
2. **First chat:**
   - streaming text and reasoning
   - an approval prompt, both approve and reject
   - a built-in tool, an MCP tool and a bigbud orchestration tool
   - an image and a PDF attachment
   - steering during a turn
   - plan, interactive and autopilot modes
   - the model list and reasoning effort
   - subagents
   - title and summary generation
3. **Restart bigbud:** the thread resumes.
4. **Remote workspace with the local runtime:** the sessionFs bridge and the bash override work.
5. **Existing compatible `copilot` on PATH:** no prompt, and it is used.
6. **Incompatible `copilot` on PATH:** the amber state appears, and Install fixes it.
   - Fix it outside bigbud instead (reinstall the PATH copy, or remove `COPILOT_CLI_PATH`): the status stays "incompatible" until a manual provider refresh, an install or uninstall in bigbud, or a restart. This is the known limitation under Implementation status; confirm each of the three clears it.
7. **Upgrade path:**
   - from a bridge build (preserved copy, then the update-required flow in Phase 2)
   - skipping the bridge build
8. **Uninstall then reinstall:** auth, chats and settings are kept.
9. **Rollback:** install the previous release over Phase 2, and Copilot still works with the version-keyed managed copy.
10. **Phase 2 only:** remote host provisioning on Linux x64 and arm64, and the isolated route requalification.

**Size evidence:** record the artifact sizes (installer and unpacked app) for each target before and after. Phase 1's expected saving is about 174 MB on darwin-arm64 (measured payload: about 332 MB less Copilot module payload than the pre-bridge app, according to the 2026-11-01 plan). Report measured numbers, not estimates.

## Acceptance Criteria

- The Phase 1 and Phase 2 release artifacts on every release target contain no `@github/copilot-<target>`, no `@github/copilot-sdk-*` and no `@microsoft/copilot-sdk-*`. Both the staging guard and the afterPack guard enforce this.
- A user without Copilot can install it in-app and complete every item in the manual matrix. A user with a compatible existing install sees no prompt.
- An incompatible runtime never produces a failed turn without explanation. It shows the amber state with an explicit action.
- After Phase 2, the repo has no imports of `@github/copilot-sdk`, and all focused tests and typechecks listed above pass.
- Rolling back from Phase 2 to the previous release keeps Copilot working for users who still have that release's pinned managed version.
- The isolated route either passes requalification at protocol 4 or keeps failing closed.

## Open Questions

1. Should a bigbud note or Kanban card track this work? None exists, and the guide asks for one when the work should have it. This does not block implementation.

## Plan validity

Based on:

- `dev` @ `2dd59f4e87f06b70973ac3cb8a4e3bd7346bc017`
- npm and GitHub metadata as of 2026-12-23: SDK v1 latest 1.0.34 (deprecated), v2 latest 2.0.16, CLI latest 1.0.129

Revalidate if any of these happen:

- the Copilot provider, runtime or packaging files change
- the v2 SDK's spawned-stdio launch flags or protocol version change
- GitHub changes the CLI licence or the npm package layout (`package/copilot` plus `LICENSE.md`)
- more than a few weeks pass before Phase 2 starts (re-pick versions)

## Handoff notes

- **Order:** Phase 0 (steps 1 and 4 are enough to start Phase 1), then Phase 1, ship it, then the rest of Phase 0, then Phase 2.
- **Settled decisions (do not reopen):**
  - slim first, v2 later, in separate releases
  - no in-process hosting
  - no automatic downloads
  - the onboarding modal stays missing-only
  - no hard-coded compatibility version ranges; the SDK negotiation is authoritative
  - the remote graph and server-only runs keep spawning the SDK's own runtime: package rename and dependency review only
  - maintenance keeps offering updates for a user's own Copilot, with a warning (user decision, 2026-12-23)
  - the Gate A and Gate B fallbacks are as written
- Commit each phase separately with detailed messages, and only with fresh approval. Never push.
- No blockers remain for Phase 1. Phase 2 depends on the recorded Phase 0 outcomes.

## Review log

- **Planner self-review:** two passes (requirements coverage, then execution readiness), done before any independent review.
- **Independent review round 1** (`plan-reviewer`): verdict Draft, with 11 findings. One was blocking: the server-only and remote runtime fallback.
  - All 11 were addressed.
  - The user decided on the maintenance offer (keep it, warn first).
  - The remote and server-only fallback was confirmed as implied by the Non-Goals.
- **Independent review round 2** (`plan-reviewer`): verdict Draft. Round-1 issues 1, 3-6 and 8-11 were resolved; issues 2 and 7 were partial. There were 6 new findings: chat routing mechanics, the picker's data source, the Phase 1 remote-graph loader hash, the test list, the 400-line limit for the maintenance row, and duplicate toasts.
  - All 6 were addressed in this revision.
  - **These final revisions have not been independently re-reviewed.** The agreed two rounds are complete.

## Appendix: Phase 0 results (2026-12-23, darwin-arm64)

These were run in temporary directories outside the repository, with a throwaway `COPILOT_HOME` and `useLoggedInUser: false`. There was no sign-in. Each standalone `@github/copilot-darwin-arm64` executable was spawned through each SDK's spawned-stdio connection.

| CLI     | SDK v1 1.0.28                                                                                | SDK v2 2.0.16                                                                                |
| ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1.0.105 | ✅ protocol 3                                                                                | ❌ "SDK protocol version mismatch: SDK supports versions 4-4, but server reports version 3." |
| 1.0.112 | ✅ protocol 3                                                                                | ❌ same mismatch                                                                             |
| 1.0.113 | ❌ "SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4." | ✅ protocol 4                                                                                |
| 1.0.129 | ❌ same mismatch                                                                             | ✅ protocol 4                                                                                |

- **Step 1:** confirmed. The cutover is at CLI 1.0.113, so a user's CLI ≥ 1.0.113 breaks SDK v1 today.
- **Step 2 / Gate A: passed.** The standalone npm CLI works with v2 spawned stdio, so the managed download artifact stays unchanged.
- **Step 3 / Gate B: pending.** It is user-run and needs a signed-in account. It only affects Phase 2.
- **Step 4:** v1 1.0.28 documents `infiniteSessions` as "enabled (default)", which matches the v2 default. Phase 2 can leave it unset or set `state.infiniteSessions` explicitly to enabled. v1 sets `streaming` and `onPermissionRequest` per call site, and bigbud already sets both explicitly.
- **Implementation note (Phase 1, step 1):** compatibility is recorded where every leased client starts (`Runtime.client.ts`), keyed by the resolved executable path. This replaces threading the path through the health check, and it covers health checks, sessions and title generation.

## Implementation status (2026-12-23)

- **Phase 0:** done, except the user-run session-continuity check (Gate B, which only affects Phase 2).
- **Phase 1:** implemented, and the focused checks and independent review are green.
  - **Step 1b: done.** The user approved the remote backend graph build. The server bundle was rebuilt (`bunx tsdown`, then `bunx tsdown -c tsdown.clientRelay.config.ts`), and `bun run remote-backend-graph --target x86_64-unknown-linux-gnu --list-loader-sites` reported the new canonical-region sha256 `bb76ce23d93e69c6aedb696e2fe4b74d3f1084fd7f3c7b881239d29135ce7107` for `src/provider/Layers/Copilot/Adapter.types.cli.ts`. That hash is now in `scripts/build-remote-backend-graph.policy.data.ts`. The `reason` text is unchanged, because the loader still resolves the optional standalone CLI the same way. The policy and vendored tests pass (16 tests).
  - **Unrelated loader sites:** the same listing showed 5 other unreviewed sites, in `@anthropic-ai/claude-agent-sdk/sdk.mjs`, `zod/v4/core/util.js` and `@effect/platform-node/dist/internal/http.js`. They come from dependency drift outside this plan and need their own review.
  - Still open:
    - **Exit evidence:** the CI slim artifacts, size measurements and the manual matrix are pending.
- **Known limitation:** if the user fixes an incompatible external Copilot outside bigbud (reinstalls the PATH copy or removes `COPILOT_CLI_PATH`), the periodic health checks skip `user-action-required` providers. The provider status stays "incompatible" until a manual provider refresh, an install or uninstall in bigbud, or a restart. Manual matrix item 6 covers it.
- **Deferred (Low):** discovery resolves as if running in Electron (`Runtime.discovery.ts:95-99`), so in `bun dev:server` and server-only runs `compatibility` can stay `unknown`. The provider message still explains the problem. Resolved in Phase 2 (see the notes below).
- **Accepted (Low):** a collapsed maintenance row shows the compatibility note only when no other reason is shown. The expanded details and the approval dialog always show it.
- **Phase 2:** implemented in the working tree (uncommitted), focused checks green. User-run items are still open (listed below).

### Phase 2 implementation notes (2026-12-23)

**Versions (step 1), checked against npm on 2026-12-23:** `@microsoft/copilot-sdk` **2.0.16** (latest stable, published 2026-12-18; the `prerelease` tag was 2.0.17-preview.6 and was not used). It declares `copilotCliVersion` **1.0.129**, which is also `@github/copilot` latest. SDK protocol 4. Both are recorded in `Runtime.release.ts`. All 8 CLI target pins (SHA-512, unpacked bytes, archive bytes) come from npm metadata. Archive bytes come from the tarball `Content-Range` header, and the method was checked against the existing 1.0.105 win32-x64 pin.

**Deviations from the written steps, and why:**

- **Step 4, client options.** v2 uses `mode` (required), `runtime: RuntimeConnection.forSpawnedStdio({ path, args, env?, workingDirectory?, baseDirectory? })`, `observability.logLevel` and `github.useLoggedInUser`, as planned. `makeCopilotClientSetup` now throws the shared missing-runtime message (`COPILOT_RUNTIME_MISSING_MESSAGE`) when nothing resolves, so `runtime` can never be omitted.
- **Step 4, discovery.** `Runtime.discovery.ts` no longer forces `isElectron: true`. Discovery now uses the same resolution order as client start, including the non-Electron SDK fallback, so server-only runs record compatibility against the executable they really launch. This closes the Phase 1 "Deferred (Low)" item. The SDK-runtime fallback is one helper, `sdkRuntimeInvocation` in `Adapter.types.cli.ts`, used by both resolver branches and by discovery.
- **Step 5, private turn (`Adapter.destination.turn.ts`).** v2 model selection is provider-qualified (`provider/id`). To keep the unqualified model id that the destination fence checks, the turn sets `inference.defaultProvider` to its single private provider. v2 requires `github.capi.enabled: false` when a default provider is set, and the private route never wanted CAPI, so this is set explicitly. The remaining v1 options were moved to their v2 groups one by one (`hooks`, `git`, `state`, `skills`, `instructions`, `tools.availableTools`).
- **Step 5, session overrides.** The remote-workspace bridge and orchestration tools now pass grouped overrides (`tools`, `state`, `mcp`, `systemMessage`). The bridge's tool definitions and the orchestration tools are merged into one `tools.definitions` list. `state.infiniteSessions` is set explicitly to `{ enabled: true }` (the v1 effective value from Phase 0 step 4).
- **Step 5, resume.** `resumeSession` gets the full session config (callbacks, tools, permissions) again, because v2 does not copy registrations from the old handle.
- **Step 6, abort.** A rejected `session.abort` while the turn is still active now stops that session record and emits one recoverable `session.exited` with exit kind `error`. If the turn already finished (Stop pressed as it completed), the session is left alone. Teardown is best-effort: unsubscribe, disconnect and client stop each run even if an earlier step fails, and a client stop that throws, reports errors or takes longer than 15 s falls back to `client.forceStop()`. The record is always removed, so a dead connection cannot leak the runtime process or leave the turn running. The ordinary `stopSession` path uses the same best-effort teardown and still reports the first failure.
- **Step 6 / Gate B fallback (pre-decided path).** Gate B is still user-run. The existing renew path applies: if `resumeSession` fails with the "session not found" text (`isSessionNotFoundError`, unchanged), bigbud creates a fresh session with the same config. Any other resume failure fails the start and stops the client. If Gate B shows a different error text for v1-created sessions, extend that matcher only.
- **Step 7, events and approvals.** `parentToolCallId` was removed from assistant message, tool start and usage events. Sub-agent attribution now uses the envelope `agentId` (fence and usage mapping updated). The destination fence also still refuses an untyped `parentToolCallId` on `assistant.message` and `tool.execution_start` as a defensive check. Modes and `rpc.mode.get/set` are unchanged. Full-access auto-approval now requires `!managedApprovalRequired && invocation.hostAutoApprovalAllowed === true` (`copilotHostMayAutoApprove`). The SDK always fills `hostAutoApprovalAllowed`: from the runtime's `approvalPolicy` when it is sent, otherwise as `!managedApprovalRequired && !requestSandboxBypass` (`session.js` `_executePermissionAndRespond`, `types.js` `resolvePermissionApprovalPolicy`). **Deliberate safety tightening:** unlike v1, full access now prompts for sandbox-bypass and enterprise-managed requests instead of auto-approving them.
- **Step 11, `Runtime.executable.ts` regex.** Not changed. The `COPILOT_PACKAGE` regex reads the manifest next to a standalone CLI binary (`@github/copilot-<target>`). The SDK platform package is located by package name (`@microsoft/copilot-sdk-${target}/package.json`), which was renamed. Its manifest is two directories above the executable and holds the SDK version, so the regex would not apply to it anyway.
- **Step 11, runtime exec bit.** v1's SDK ran `makeExecutable()` before spawning its runtime; bigbud now spawns `prebuilds/<target>/copilot-runtime` directly. The 2.0.16 linux tarballs ship it as 0755, and staging keeps any exec bit (as 0700). `pruneGraphExternals` now also requires the target's `copilot-runtime` and sets it to 0755, so a future tarball without the bit cannot produce a graph whose runtime fails to spawn (`stage_keeps_the_copilot_sdk_runtime_executable`).
- **Step 11, lockfile layout.** `npm install --package-lock-only` first nested `koffi`, `vscode-jsonrpc` and `zod` under `@microsoft/copilot-sdk/node_modules/`, which would have moved policy-reviewed loader paths. The nested v1 leftovers were dropped and the lock was regenerated with the same command. npm then hoisted them to the top level, and no unrelated package changed (`npm dedupe` was tried and rejected because it bumped unrelated AWS packages).
- **Step 11, loader policy.** After rebuilding the server bundle and relay, the `--list-loader-sites` listing gave new region hashes for `Runtime.executable.ts` (`b35e5d9c…`) and `Adapter.types.cli.ts` (`62eac376…` after the `sdkRuntimeInvocation` extraction), and new file hashes for `koffi/src/koffi/index.cjs` 3.3.8 (`61ff60d8…`) and `@koromix/koffi-linux-{arm64,x64}/index.js` 3.3.8 (`868dd922…` / `fbe4d645…`). The koffi loading logic is the same (computed `@koromix/koffi-<platform>` name, then glibc/musl `koffi.node`), so the reasons stay. The native addon entries now point at `@microsoft/copilot-sdk-linux-${npm}`, and the prune plan targets the `@microsoft` platform package. Both x86_64 and aarch64 listings now show only the 5 pre-existing unrelated sites and 0 refusals.
- **Step 11, zod 4.6.7.** It does not change what the policy covers. `@microsoft/copilot-sdk` lists zod as a dependency, but its `dist` never imports it. zod 4.6.7 also keeps the same aliased `const F = Function; new F("")` probe as 4.3.6, which the scanner does not flag. The flagged `zod/v4/core/util.js` site is the server's own bundled zod 4.3.6 chunk, so it stays on the pre-existing unrelated list.
- **Step 11, licences.** v1 entries were replaced with `@microsoft/copilot-sdk@2.0.16` and `@microsoft/copilot-sdk-linux-{arm64,x64}@2.0.16`, plus `@koromix/koffi-linux-{arm64,x64}@3.3.8`. The SDK `LICENSE` was taken from tag `v2.0.16` (commit `14faabdd6c979854d1302eb4468a48efbfb810c4`) and is identical to v1. The CLI licence is byte-identical to the vendored copy. ripgrep was taken at 16.0.0 (`669cb4c755db20b26c3af3d923c042ae224c7496`), with licence bytes identical to 15.0.0. The PCRE2 10.46 and tgrep entries are reused. The koffi 3.3.8 licence was taken from the npm tarball's `LICENSE.txt` (copyright year and whitespace differ from the old copy).
- **Step 12.** `isolatedCopilotVersion` is now 1.0.129, a new `isolatedCopilotProtocolVersion = 4` is checked exactly in `Adapter.destination.sandbox.ts`, and the workflow's `COPILOT_VERSION` is 1.0.129. Because the exact pin now equals the managed runtime, a separate **qualification gate** keeps the route closed: `isolatedCopilotQualifiedVersion` in `Adapter.destination.linux.ts` stays at the last qualified version (1.0.69), and `openPrivateCopilot` refuses with the existing "Unqualified Copilot CLI or protocol version." error before any launch while it differs from `isolatedCopilotVersion` (`Adapter.destination.qualification.test.ts`). The live suite in `Adapter.destination.test.ts` (run by the macOS qualification workflow with `BIGBUD_TEST_ISOLATED_COPILOT_BINARY`) opens the gate through a test-only `vi.mock`, so it is the requalification evidence. After it passes on every covered platform, set `isolatedCopilotQualifiedVersion` to `isolatedCopilotVersion` and record the runs here. Requalification runs are user steps and have not been done.

**Known risk, not handled:** v2 `session.setModel` can throw `ModelSwitchConfirmationRequiredError` (new in v2). bigbud reports it as an ordinary model-switch failure.

**Still open (user steps):** Gate B (resume a v1-created session under v2, signed in); isolated-route requalification on every platform; the manual matrix on Phase 2 artifacts; artifact size evidence before and after; CI slim artifacts checked for no `@microsoft/copilot-sdk-<target>` and no `@github/copilot-<target>`.
