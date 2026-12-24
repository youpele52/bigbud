# Cursor → Grok Build Provider Upgrade Plan

**Date:** 23 December, 2026
**Status:** Implemented 23 December 2026 (macOS live evidence only; Windows and Linux unverified). Deferred items are listed in the Progress Log.
**Owner:** bigbud server (provider/ACP), contracts, web provider settings
**Inspected baseline:** branch `dev` at `2dd59f4e87f`. Re-check the file:line references before each phase if `dev` moves, and re-run the Phase 0 probes after any Grok release newer than 2.0.25.

**Settled decisions (user, 23 December 2026):**

- One provider, shown as plain **"Grok Build"**. It supports both the legacy Cursor CLI and unified Grok Build 2.x, and it supersedes Phase 4 (Grok Build) of `/Users/youpele/DevWorld/bigbud/docs/plans/2026-09-28-droid-cline-grok-build-provider-integration-rough-plan.md`.
- Phase 0 may sign in to Grok in an isolated `GROK_HOME` and run a few short paid prompts on each OS.

## Summary

Cursor's CLI has been merged into **Grok Build 2.0**, xAI's unified terminal agent. It ships as `grok` (Rust TUI, version `2.x`) with Cursor's agent harness inside an `agent-host` daemon. The installer and the legacy CLI's `update --channel grok` both repoint the `agent` command, which is bigbud's default Cursor binary, at the new host. Without changes, bigbud's Cursor provider will silently start running Grok Build on users' machines with:

- the wrong auth method,
- a launch flag (`-e`) that Grok rejects,
- a usage-limit source for the wrong billing model,
- stale names and docs throughout.

The plan:

- Keep the persisted provider kind `cursor`, so existing threads and settings carry over.
- Teach it to detect which host it is driving: the legacy Cursor CLI or unified Grok Build.
- Launch and authenticate each host correctly.
- Move usage limits to Grok's own `grok usage --json`.
- Rename the provider in the UI to **Grok Build**.

Subagents are not part of this plan. They follow it (see Non-Goals).

## Related Work

- Parent thread: "Subagents: support all providers + chat while they run". It owns provider subagent support and deliberately left Cursor out. Its plan is `/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-23-provider-subagents-plan.md`, which covers the decision at line 27 and the follow-up note at line 78.
- Its ACP schema phase regenerates `packages/effect-acp` from ACP v1.20+ (`/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-23-provider-subagents-plan.md:135`). This plan depends on that work and must not do its own regeneration.
- Earlier plan `/Users/youpele/DevWorld/bigbud/docs/plans/2026-09-28-droid-cline-grok-build-provider-integration-rough-plan.md`. It planned Grok Build as a **new** provider kind built on the _legacy_ Grok CLI (Phase 4). The products have since merged, so this plan supersedes that plan's Grok Build part (see Decision Gate D1).
- Bigbud note / Kanban card: none identified. The workspace tools returned "Workspace tools are not ready" during research, so neither could be searched. See Open Questions.

## Problem

### Verified facts (external)

All docs were fetched on 23 December 2026.

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Source                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| F1  | `https://cursor.com/docs/cli/acp` returns 308 → `https://docs.grok.com/build/cli/headless-scripting#acp`. `https://cursor.com/docs/cli/installation` returns 308 → `https://docs.grok.com/build/overview#install`.                                                                                                                                                                                                                                                                          | `curl -I`                                                                                                             |
| F2  | The Grok Build TUI is the `grok` command. Install with `curl -fsSL https://x.ai/cli/unified/install.sh \| bash` (Windows: `irm https://x.ai/cli/unified/install.ps1 \| iex`). Update with `grok update`.                                                                                                                                                                                                                                                                                    | https://docs.grok.com/build/overview                                                                                  |
| F3  | "The new Grok Build CLI combines … the Grok CLI and the `agent` CLI." Legacy `agent` CLI users switch with `cursor-agent update --channel grok` and go back with `cursor-agent update --channel cursor`. Unified versions start with `2.`.                                                                                                                                                                                                                                                  | https://docs.grok.com/build/whats-new                                                                                 |
| F4  | Changelog, Grok Build 2.0.5 (30 Nov 2026): unifies the TUI with "Cursor's upgraded agent harness". Adds "Cursor CLI compatibility … login import, resuming Cursor CLI chats directly in `/resume` and `/resume-cursor`, `grok whoami`, `grok team list`, `grok acp`, command and flag aliases (`resume`, `ls`, `about`, `upgrade`, `-f`, `--workspace`, `--plan`, `--list-models`)". 2.0.9 (3 Dec): "The Grok Build 2.0 installer creates a `cursor-agent` command when that name is free". | https://grok.com/product/build/changelog                                                                              |
| F5  | ACP is `grok agent stdio`. For scripts and ACP, pass `--no-auto-update` (or set `[cli] auto_update = false` in `~/.grok/config.toml`). The doc example picks auth `xai.api_key` or `cached_token` from `initialize.authMethods`.                                                                                                                                                                                                                                                            | https://docs.grok.com/build/cli/headless-scripting                                                                    |
| F6  | Auth options: browser OIDC (`grok login`), device code (`grok login --device-auth`), an external `auth_provider_command`, or an API key (`XAI_API_KEY` / `model.api_key`). Config layers are `/etc/grok/managed_config.toml`, `~/.grok/managed_config.toml`, `~/.grok/config.toml`, `~/.grok/requirements.toml` and `/etc/grok/requirements.toml`. `GROK_HOME` defaults to `~/.grok`.                                                                                                       | https://docs.grok.com/build/enterprise                                                                                |
| F7  | Usage is a **weekly** first-party pool per seat on "The X Subscription". Third-party models (Anthropic, Google, OpenAI) are paid Additional Usage from prepaid credits. Usage is recorded on the `Cursor` product line. Teams/Enterprise also pay a $0.25/M-token "Grok Build token rate" on eligible third-party requests.                                                                                                                                                                 | https://docs.grok.com/x-subscription/usage-limits, https://docs.grok.com/x-subscription/cursor-token-rate             |
| F8  | `grok models` lists models. `/model` lists third-party and open models next to Grok, depending on the plan.                                                                                                                                                                                                                                                                                                                                                                                 | https://docs.grok.com/build/cli/reference, https://docs.grok.com/build/whats-new                                      |
| F9  | ACP schema: the latest releases are `v1.26.1` and `schema-v1.39.1` (22 Dec 2026). bigbud generates from `v0.11.3`.                                                                                                                                                                                                                                                                                                                                                                          | `gh api repos/agentclientprotocol/agent-client-protocol/releases`, `packages/effect-acp/src/_generated/meta.gen.ts:2` |

### Verified facts (local probes)

The binaries were probed without login and without model calls. Grok was run with `HOME`/`GROK_HOME` pointed at a throwaway `/tmp/grok-dl/home`.

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Evidence                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| L1  | No `grok` binary and no `~/.grok` exist on this machine. `~/.local/bin/agent` and `~/.local/bin/cursor-agent` both link to `~/.local/share/cursor-agent/versions/2026.11.22-e9042b2/cursor-agent`. `cursor-agent about --format json` reports `latestVersion: 2026.12.15-99da7c2` and `agentHost: null`. The legacy CLI is still being released.                                                                                                                                                                                               | `ls -la ~/.local/bin`, `about --format json`                                    |
| L2  | `cursor-agent update --help` says: "`grok` switches agent, grok, cursor-agent and `cursor agent` to the Grok CLI". The switch is gated by server feature flags `cli_grok_host_switch` and `cli_grok_host_default_switch` (both default `false` in this bundle). The switch record lives in the Cursor config dir (`grok-switch.json`). The new host is `$GROK_HOME/bin/agent-host`.                                                                                                                                                            | bundle `index.js`, `135.index.js`, `603.index.js` (`./src/agent-host-switch/*`) |
| L3  | The unified installer (`install.sh`, 681 lines) links `~/.local/bin/{agent-host,grok,agent,gork}` → `$GROK_HOME/bin/*` → `agent-host`. It also links `cursor-agent` when that name is free. It leaves `grok`/`agent` alone only while a Cursor switch record is pending or active. **So installing Grok Build repoints bigbud's default `agent` binary.**                                                                                                                                                                                      | `/tmp/grok-dl/script/install.sh` lines 1–28, 595–630                            |
| L4  | The current unified release is `2.0.25`: `grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]`. The Mach-O arm64 binary is 329 MB and its sha256 matched `.sha256`.                                                                                                                                                                                                                                                                                                                                                                           | `https://x.ai/cli/unified/latest`, `--version`                                  |
| L5  | `grok --no-auto-update agent stdio` **and** bigbud's current `grok --trust acp` both start the same ACP agent. `initialize` returns `protocolVersion: 1`, `loadSession: true`, `sessionCapabilities: {list, resume, close}`, `authMethods: [{id: "grok.com"}]` (also with `XAI_API_KEY` set), plus `_meta.modelState` (`currentModelId: "default"` / "Auto", `acceptsUnlistedModelIds: true`) and `x.ai/*` capability keys. `session/new` without auth returns `-32000 Authentication required`.                                               | `/tmp/grok-dl/probe/init.mjs` output                                            |
| L6  | `grok -e <url> --trust acp` fails: `error: unexpected argument '-e' found` (exit 2).                                                                                                                                                                                                                                                                                                                                                                                                                                                           | probe                                                                           |
| L7  | `grok about --format json` keeps the Cursor JSON shape (`cliVersion`, `subscriptionTier`, `userEmail`, `agentHost`, …). Signed out, it gives `userEmail: null`.                                                                                                                                                                                                                                                                                                                                                                                | probe                                                                           |
| L8  | `grok usage [--json]` prints "your plan's usage limit" and needs Grok's background service.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `grok usage --help`                                                             |
| L9  | The cursor-agent 2026.11.22 ACP server: methods `cursor/ask_question`, `cursor/create_plan`, `cursor/update_todos`, `cursor/task`, `cursor/generate_image`, `cursor/list_available_models`; auth id `cursor_login`. With `clientCapabilities.subagents` **or** `clientCapabilities._meta.subagents` set, it advertises `sessionCapabilities.subagents` and sends `subagent_spawned` / `subagent_state_update` session updates carrying `_meta` (cursor metadata).                                                                              | bundle `206.index.js`                                                           |
| L10 | Strings in the Grok 2.0.25 binary include `cursor/ask_question`, `cursor/create_plan`, `cursor_login` (in a credential-kind list with `hub`, `api_key`, `auth_token_file`), `x.ai/ask_user_question`, `x.ai/session/*`, `x.ai/usageUpdate`, `subagent_spawned` (its own session store, `child_session_id`). They do **not** include `cursor/update_todos`, `cursor/task`, `subagent_state_update`, `subagent_update` or `parameterizedModelPicker`. Grok did not advertise subagent support when `initialize` sent `subagents: {}` signed out. | `strings` + unpacked runtime under `/tmp/grok-dl/home/.grok/runtime`            |

| L11 | Signed out (isolated home), Grok's `authenticate` with `grok.com` **or** `cursor_login`, even with `_meta: { headless: true }`, never answers: no reply within 20 s, and Grok logs "ACP EOF drain timed out … pending: 1". bigbud's runtime currently sets no `authenticateTimeout` for Cursor (only Antigravity sets one, `acp/AntigravityAcpSupport.ts:29`), so a signed-out Grok session start would hang. | `/tmp/grok-dl/probe/auth.mjs`, `/tmp/grok-dl/home/.grok/logs/unified.jsonl` |
| L12 | `grok --no-auto-update agent stdio` is accepted, although `--no-auto-update` is not listed in `--help`. The legacy `cursor-agent --version` prints a bare `2026.11.22-e9042b2`; Grok prints `grok 2.0.25 (…) [unified]`. | probes, `--version` |
| L13 | `grok login --device-auth` prints a `https://cursor.com/api/auth/login?…surface=grok-build…` URL: Grok sign-in uses the Cursor account system. | `/tmp/grok-dl/login.log` |

### Assumptions (Phase 0 status, macOS, 23 December 2026)

Evidence: `/Users/youpele/DevWorld/bigbud/docs/validation/2026-12-23-grok-build-acp-qualification.md`.

- A1: **Settled.** Signed in, Grok advertises `cached_token` and `grok.com`. `grok.com` answers in 667 ms. `cursor_login` is not advertised.
- A2: **Settled, true.** `session/new` returns a `model` `configOptions` select, plus `_meta.modelState` with `acceptsUnlistedModelIds: true`. No effort option was advertised for `grok-4.7` on the Free plan.
- A3: **Settled.** Questions use `_x.ai/ask_user_question` (new shape). Plans: `_x.ai/exit_plan_mode`, then `cursor/create_plan` when the client answers "method not found". No `cursor/update_todos`; todos come inside `cursor/create_plan`.
- A4: **Settled, true.** Grok's `session/load` reopened a real legacy Cursor chat (copied into the isolated home with the user's approval, then deleted) and replayed its history.
- A5: **Settled, false.** The modes are `default` ("Agent"), `plan` and `ask`.
- A6: Grok's ACP subagent frames: unknown (see Non-Goals).

### What breaks or is stale in bigbud

Severity key: **Break** = fails or misbehaves after `agent` becomes Grok. **Stale** = wrong text or data but still works.

The file:line references are at the inspected baseline `2dd59f4e87f`, before this work; every row is now addressed (see the Progress Log).

| Area                       | File:line                                                                                                                                                                                                                                                                                                     | Issue                                                                                                                                                                                                                       | Severity               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Spawn args                 | `apps/server/src/provider/acp/CursorAcpSupport.ts:39-49`                                                                                                                                                                                                                                                      | `-e <apiEndpoint>` is rejected by Grok (L6), so every session fails when `apiEndpoint` is set. It also lacks `--no-auto-update` (F5).                                                                                       | Break (endpoint users) |
| Auth                       | `CursorAcpSupport.ts:59`, `Layers/Cursor/Provider.discovery.ts:42`; fallback in `acp/AcpSessionRuntime.start.ts:165-176`                                                                                                                                                                                      | The hardcoded `cursor_login` is not advertised. The runtime falls back to `authMethods[0]` (`grok.com`), which works by accident. Signed-out errors still say "Run `agent login`".                                          | Fragile                |
| Status probe               | `Layers/Cursor/Provider.ts:103-130`, `Provider.about.ts:150-263`                                                                                                                                                                                                                                              | `about --format json` still parses (L7). Messages and labels say "Cursor Agent" and "`agent login`". The auth label says "Cursor … Subscription", but the plan names are now X Subscription tiers.                          | Stale                  |
| Settings default           | `packages/contracts/src/core/settings.ts:259-264`                                                                                                                                                                                                                                                             | `binaryPath` defaults to `agent`, which silently changes meaning (L3). `apiEndpoint` only works on legacy.                                                                                                                  | Break (implicit)       |
| Usage limits               | `Layers/Cursor/Provider.usageLimits.ts:5-12`, `.credentials.ts:10-27`, `.normalize.ts`                                                                                                                                                                                                                        | Scrapes the undocumented `cursor.com/api/usage-summary` with the Cursor IDE `state.vscdb` JWT and maps monthly windows. Grok uses weekly pools and prepaid credits (F7) and has a supported `grok usage --json` (L8).       | Stale/wrong            |
| Model discovery            | `Provider.discovery.ts:54-166`, `Provider.config.ts`                                                                                                                                                                                                                                                          | Assumes ACP `configOptions` and `parameterizedModelPicker` (Grok lacks the latter, L10). With A2 false, Grok shows no live models.                                                                                          | Break (A2)             |
| Default models             | `packages/contracts/src/constants/model.constant.ts:33,56`                                                                                                                                                                                                                                                    | `claude-sonnet-4-5` / `claude-haiku-4-5` defaults may not exist in Grok's catalog (Grok default is "Auto").                                                                                                                 | Unverified             |
| Extensions                 | `acp/CursorAcpExtension.ts:1-4`, `Layers/Cursor/Adapter.startSession.extensions.ts:49-130`                                                                                                                                                                                                                    | The docs link is dead (308, F1). `cursor/update_todos` is absent from Grok (L10). Grok asks questions only through `_x.ai/ask_user_question`, which had no handler, so every Grok question failed (Phase 0). **Fixed.**     | Break (fixed)          |
| Modes                      | `Layers/Cursor/Provider.modes.ts:1-44`                                                                                                                                                                                                                                                                        | Grok's implement mode is `default`, not `agent` (A5). The alias mapping already selects it, but the access table did not classify it. **Fixed.**                                                                            | Stale (fixed)          |
| Provisioning recipe        | `apps/server/src/provider-provisioning/recipes/cursor.ts:3-31`                                                                                                                                                                                                                                                | `commandNames: ["agent"]`, `userStep: "agent login"` and `docsUrl` (redirects) are all Cursor-specific.                                                                                                                     | Stale                  |
| Web settings / labels      | `apps/web/src/components/chat/provider/providerDescriptors.tsx:218-231`, `packages/contracts/src/constants/provider.constant.ts:34`, `apps/web/src/components/ProviderRecoveryToastCoordinator.logic.ts:10`, `apps/web/src/components/usage/UsageExternalData.tsx:12`, `apps/web/src/components/Icons.tsx:47` | Strings like "Cursor agent binary path (agent CLI)" and "Cursor", plus the Cursor icon.                                                                                                                                     | Stale                  |
| Terminal agent detection   | `apps/server/src/terminal/terminalAgents.ts:47-51`                                                                                                                                                                                                                                                            | Does not recognise `grok`, `agent-host` or `gork`.                                                                                                                                                                          | Stale                  |
| Maintenance/vendor updates | `crates/bigbud-maintenance/src/vendor/discover.rs:43-45`, `vendor/folders.rs:58-80`, `usage.rs:117`                                                                                                                                                                                                           | Only knows the `~/.local/share/cursor-agent/versions` layout. A Grok install (`$GROK_HOME/downloads/agent-host-<v>-<platform>` behind `$GROK_HOME/bin/agent-host`) is not discovered, so it gets no version or update info. | Stale                  |
| Local usage scan           | `apps/desktop/src/externalUsage.sources.ts:337-343`                                                                                                                                                                                                                                                           | Scans `~/.cursor/projects/*/agent-transcripts`. Grok stores sessions under `~/.grok` (format unverified).                                                                                                                   | Stale                  |
| Skill discovery            | `apps/server/src/provider/Layers/DiscoveryRegistry.descriptors.acp.ts:20-56`                                                                                                                                                                                                                                  | `.cursor/skills*` only. Grok also reads `.grok/…` (F4 changelog; agents under `.grok/agents`, L2 bundle).                                                                                                                   | Stale                  |
| Remote workspace           | `apps/server/src/workspace-access/WorkspaceProviderPolicy.ts:14`; `remote-workspace-bridge/remoteWorkspaceAcpBridge.production.native.test.ts:24`                                                                                                                                                             | Built around the `cursor-agent` launcher.                                                                                                                                                                                   | Check                  |
| Text generation            | `apps/server/src/git/Layers/CursorTextGeneration.ts:84-90`                                                                                                                                                                                                                                                    | Uses `withCursorAcpRuntime`, so it inherits the spawn/auth fixes.                                                                                                                                                           | Follows Phase 1        |

## Goals

- Users with either the legacy Cursor CLI or Grok Build 2.x installed can start, resume, interrupt and stop bigbud "cursor" threads without manual changes.
- bigbud detects the host flavour (`legacy-cursor` / `grok-unified`) and launches, authenticates and reports status correctly for each.
- Existing Cursor threads and settings keep working. A resume that cannot work fails visibly; it never silently starts a fresh session.
- Usage limits come from a documented Grok source for Grok hosts.
- The UI names the provider **Grok Build** and gives correct install, login and update guidance.

## Non-Goals

- **Cursor/Grok subagents.** These are owned by the provider-subagents thread and follow this upgrade. Facts to hand over:
  - The installed cursor-agent 2026.11.22 sends `subagent_spawned` / `subagent_state_update` session updates with `_meta` cursor metadata when the client sets `clientCapabilities.subagents` (or `_meta.subagents`) (L9).
  - ACP v1.20.0 standardised `subagent_update`.
  - Grok 2.0.25's ACP frames are unverified (L10).
  - Until that follow-up, this plan keeps `subagents` **unset** in Cursor/Grok `initialize`.
- Regenerating `packages/effect-acp` (owned by the subagents plan, Phase 3 "ACP schema").
- A new provider kind, a direct xAI API provider, or Grok cloud send / Remote Control / workflows.
- Running bigbud's installer for Grok. bigbud never runs vendor installers (`recipes/cursor.ts:30`).
- Removing legacy Cursor CLI support while Cursor still ships it (L1).

## Current State

- **Spawn:** `buildCursorAcpSpawnInput` → `{ command: binaryPath || "agent", args: [-e endpoint]? + ["--trust", "acp"] }` (`CursorAcpSupport.ts:39-49`). It is used by sessions (`makeCursorAcpRuntime`), one-shot text generation (`withCursorAcpRuntime`) and probes (`Provider.discovery.ts:28-47`).
- **Auth:** the preferred id `cursor_login`, with a fallback to the first advertised method (`AcpSessionRuntime.start.ts:103-114,165-176`).
- **Client capabilities:** `_meta.parameterizedModelPicker: true` (`Provider.shared.ts:19-23`).
- **Resume:** `parseCursorResume` (`Adapter.helpers.ts:153`) → `resumeSessionId` (`Adapter.startSession.ts:108,143`). The default reopen is `session/load`; `session/resume` is used when `resumeMethod: "resume"` (`AcpSessionRuntime.options.test.ts:100-105`).
- **Status:** `about --format json`, falling back to text `about` (`Provider.ts:126-130`), with an 8 s timeout (`Provider.about.ts:23`). The hourly refresh is in `Provider.shared.ts:18`.
- **Working tree:** clean for every file this plan touches (checked at `2dd59f4e87f` on `dev`). Unrelated uncommitted work exists elsewhere; leave it alone.

## Phases

### Phase 0: Live qualification (no code; needs user approval for paid calls)

**Goal:** settle A1–A5 on real signed-in hosts. Record the results in `/Users/youpele/DevWorld/bigbud/docs/validation/2026-12-23-grok-build-acp-qualification.md`, following the format of `docs/validation/antigravity-acp-qualification-2026-12-21.md`.

1. Install Grok 2.x in an **isolated** `GROK_HOME` and `HOME`, or run the downloaded `agent-host` binary directly, so the user's `~/.local/bin/agent` is not repointed. Never run `cursor-agent update --channel grok` on the user's machine without asking.
2. Sign in (`grok login` or device code; the user does this). Probe `initialize` → `authMethods`, then `session/new` → `configOptions` / `modes` / `_meta.modelState`, then `session/set_config_option` (model, mode, effort), `session/set_mode`, `session/list`, `session/load` and `session/resume`. These are not model calls.
3. **Ask the user first:** run one short prompt per host to observe `cursor/ask_question` vs `x.ai/ask_user_question`, `cursor/create_plan`, plan/todo updates, permission requests and `session/cancel`.
4. Test `session/load` with a real legacy Cursor chat id from an existing bigbud thread (A4).
5. Run `grok usage --json` and record its schema (L8).
6. Repeat a minimal subset on Windows (`install.ps1`; layout under `%LOCALAPPDATA%`) and Linux.

**Exit:** a table of supported/unsupported/unverified features per host and version. Pin the minimum Grok version (proposal: `2.0.25`).

### Phase 1: Host detection and correct launch/auth (independently shippable)

**Depends on:** the facts already verified signed out (L5, L6, L11, L12). The signed-in auth ids (A1) are a Phase 0 refinement. The runtime's existing "fall back to the first advertised method" (`AcpSessionRuntime.start.ts:165-176`) covers a different signed-in id until then.

1. Add `Layers/Cursor/Provider.host.ts` (under 400 lines), containing:
   - A pure `detectCursorHostFromVersion(text)`:
     - `grok <semver>` or a bare `2.x.y` → `"grok-unified"`;
     - `YYYY.MM.DD-<hash>` → `"legacy-cursor"`;
     - anything else → `undefined`.
   - An effect `resolveCursorHost(binaryPath, spawner)`:
     - It resolves the command on `PATH` with `resolveCommandPath` (`apps/server/src/utils/commandPath.ts`) and keys a small module cache by realpath and mtime, so a channel switch that repoints `agent` is picked up.
     - It runs `<binary> --version` (bounded, 5 s) through `makeShellSafeCommand`, as `runCursorCommand` does (`Provider.ts:103-123`).
     - An unknown answer or a failure falls back to `"legacy-cursor"`, which is today's behaviour.
   - The status probe instead derives the host from `about`'s `cliVersion` (no extra process) and passes it to model discovery.
2. Change `buildCursorAcpSpawnInput(settings, cwd, host)`:
   - Legacy: unchanged, `[-e ep] --trust acp`.
   - Grok: `--no-auto-update agent stdio` (F5, L12).
   - Grok with `apiEndpoint` set: never pass `-e` (L6). The status probe reports a **warning** ("The API endpoint setting applies to the legacy Cursor CLI only").
3. Auth per host:
   - Preferred id: `cursor_login` for legacy, `grok.com` for Grok (L5).
   - Grok only: set `authenticateTimeout` (30 s). Map the timeout through `isAcpAuthenticateTimeoutError` to a sign-in error ("Grok Build is signed out. Run `grok login` …") with `failureClass: "auth-or-quota"`, following `mapAntigravityStartError` (`Layers/Antigravity/Adapter.helpers.ts:200-235`). This is needed because of L11.
4. Keep `parameterizedModelPicker` for both hosts: Grok ignores unknown capability `_meta` (L5 answered `initialize` normally with it set). Leave `subagents` unset (Non-Goals).
5. Update the `Provider.ts` / `Provider.about.ts` messages per host ("Run `grok login`" vs "`agent login`"; "Grok Build" instead of "Cursor Agent"). Label the subscription without the "Cursor" prefix.
6. `makeCursorAcpRuntime` resolves the host when the caller does not pass one, so sessions and one-shot text generation (`CursorTextGeneration.ts`) both get the host-aware spawn and auth from one place. The discovery probe takes the host from the status probe.

**Tests:**

- Unit: host detection for both version formats and garbage input.
- Spawn args per host, including the endpoint warning (`acp/CursorAcpSupport.test.ts`).
- Auth preference (`AcpSessionRuntime.options.test.ts` style).
- About parsing with a Grok fixture (`Provider.about.test.ts`, `Provider.status.test.ts`), and the endpoint warning (`Provider.about.test.ts`).
- Fake-agent lifecycle: `CursorTextGeneration.test.fakeAgent.ts` emitting the Grok `initialize` shape from L5.

**Exit:** existing Cursor tests pass unchanged, and the Grok fixtures pass.

### Phase 2: Models, modes and extensions on Grok

**Depends on:** Phase 0 steps 2–3, and Phase 1.

1. Model discovery: Grok exposes `configOptions` (A2), so the current path is reused and no `_meta.modelState` reader is needed. (Original fallback idea, not built: a reader for `_meta.modelState.availableModels` in `Provider.config.ts` (or a new `Provider.config.grok.ts` if it would pass 400 lines). Honour `acceptsUnlistedModelIds` so custom models stay allowed.) The per-model capability probe (`Provider.discovery.ts:67-166`) is kept unchanged on Grok; see the Progress Log.
2. Defaults (**done, differently**): Grok rejects any model it does not advertise with `-32602`, even `default` and despite `acceptsUnlistedModelIds`. Instead of changing the contract defaults, `applyCursorAcpModelSelection` skips `set_config_option` on the Grok host when the requested model is not in the advertised model list, logs a warning and keeps the session's current model. The legacy CLI is unchanged.
3. Modes (**done**): Phase 0 saw `default` / `plan` / `ask` and no `auto` or always-approve mode. `CURSOR_MODE_REQUIRES_ACCESS` now gives `default` the same access as `agent`. The seed list stays the legacy one; a live Grok session replaces it with its own list.
4. Extensions:
   - Keep the `cursor/ask_question` and `cursor/create_plan` handlers. Grok still sends `cursor/create_plan`.
   - **Done:** handle `_x.ai/ask_user_question` (`acp/GrokBuildAcpExtension.ts`). Its shape differs from Cursor's, so it has its own schema and reply builder, while the pending-question flow is shared in `Adapter.startSession.extensions.ts`.
   - Leave `_x.ai/exit_plan_mode` unhandled: the "method not found" reply makes Grok fall back to `cursor/create_plan` (verified).
   - Todos arrive inside `cursor/create_plan`, so no extra handling is needed.
   - **Done:** the docs link in `CursorAcpExtension.ts:2` now points to the Grok docs.

**Tests:**

- Model fallback on Grok (`acp/CursorAcpSupport.modelSelection.test.ts`, and the `grok` fake-agent lifecycle test).
- Mode-group mapping.
- Extension handler tests mirroring `Adapter.startSession.extensions.test.ts` for any new method.

### Phase 3: Usage limits for Grok hosts

**Depends on:** Phase 0 step 5.

1. Add `Provider.usageLimits.grok.ts`, which runs `grok usage --json` with a bounded timeout and normalises the plan period (`weekly`, `monthly` or none) into a window, plus pay-as-you-go credits. Use `ServerProviderUsageLimitWindow` and `extraUsage`. Never treat missing values as zero; follow the rule in `Provider.usageLimits.normalize.ts:11`.
2. Pick the reader per host. Keep the dashboard scraper for legacy only, and only while it returns data. The X Subscription unification (F7) may already have changed `cursor.com/api/usage-summary`; Phase 0 checks this read-only with the existing credential.
3. Leave the `state.vscdb` credential reader in place for legacy. It is read-only and never renews.

**Tests:** normaliser unit tests from recorded `grok usage --json` output with secrets stripped. Selector tests per host.

### Phase 4: Naming, settings and surrounding integrations

**Depends on:** Phase 1. It can run alongside Phases 2–3.

1. Display name: change `PROVIDER_DISPLAY_NAMES.cursor` to "Grok Build". The provider kind `cursor` and the `providers.cursor.*` settings keys stay. The name is plain "Grok Build" (settled). Replace the Cursor icon with a Grok Build mark only from an official xAI asset; until one is added, keep the existing icon and record that as a follow-up. Update the web descriptor strings ("Grok Build binary path (`grok` or legacy `agent`)") and the recovery toast and usage labels.
2. Settings default: keep `binaryPath` default `"agent"` so the change does not break anyone; the `agent` name resolves to whichever host is installed. Document that `grok` is also valid (**done**, doc comments in `packages/contracts/src/core/settings.ts`). The `apiEndpoint` field is not shown in the web settings, so the "legacy Cursor CLI only" note lives in the schema comment and the status warning.
3. Provisioning recipe: keep `commandNames: ["agent"]` to match the `binaryPath` default (both installers link `agent`; the runtime detects the host). Set `userStep: "grok login"` (per host). Recipe validation forbids piped installer commands, so the manual fallback is a "See vendor docs" line plus the docs URL, not the F2/F3 `curl … | bash` lines. `docsUrl: https://docs.grok.com/build/cli/headless-scripting#acp`.
4. Terminal detection: add `grok`, `agent-host` and `gork` executables, plus the `/.grok/` script path, under the same provider.
5. Maintenance crate: add a Grok layout, `$GROK_HOME/downloads/agent-host-<version>-<platform>` behind `$GROK_HOME/bin/agent-host`, with the version taken from the file name. Releases come from `https://x.ai/cli/unified/latest` and updates go through `grok update`. Keep the cursor-agent layout.
6. Local usage and skills: add Grok paths once Phase 0 records the `~/.grok` session/transcript and skills layout. Until then, do not guess.

**Tests:** Vitest for the recipe (`recipes/cursor.test.ts`), terminal detection and discovery descriptors. Rust tests in `vendor.tests.rs` for the new layout. The settings label is covered by the web unit tests for the descriptors; no browser test was added (see the Progress Log).

### Phase 5: Migration and rollout of existing threads

**Depends on:** Phases 1–2 and the A4 result.

- **Settings:** no schema migration is needed; the keys are unchanged. A user who pinned `binaryPath` to a `cursor-agent` versions path keeps the legacy host until they change it. Surface an informational status note when the legacy CLI reports `latestStatus` or Cursor announces the end of the legacy channel.
- **Threads:** the persisted `resumeCursor.sessionId` is a Cursor chat id.
  - If A4 holds, Grok loads it and nothing changes.
  - If A4 fails, the adapter must **fail the resume visibly** with a message ("This chat was created by the legacy Cursor CLI; Grok Build could not reopen it. Start a new thread or switch the binary back to the legacy CLI"). It must not fall back to a fresh session; use `resumeFailurePolicy: "fail"`, see `AcpSessionRuntime.options.test.ts:117`.
  - ~~Also record the host flavour inside new resume cursors.~~ Not needed: A4 holds and the host is detected at runtime.
- **Reliability:** do not change the existing stop/interrupt/release paths (`AcpChildProcessRelease.ts`, `AcpSessionStop.ts`, `AcpTurnInterrupt.ts`). Grok's `agent-host` daemon may outlive the stdio child, so Phase 0 should check that killing the process group leaves no orphaned turns. Record whether a `leader` daemon is involved; the `--leader` / `--no-leader` flags exist (help output). If one is, pass `--no-leader`.
- **Rollback:** the host flavour is detected at runtime. Pointing `binaryPath` back at a legacy `cursor-agent` binary restores the old behaviour with no data change.

## Risks And Decision Gates

- **D1: one provider or two?** **Settled 23 Dec 2026: one.** (`cursor` kind, shown as "Grok Build"). Cursor's harness is now Grok Build's harness (F3/F4). The `agent` name already moves on its own (L3). Two providers would show the same account and the same sessions twice. Rejected alternative: a separate `grokBuild` kind next to `cursor`. That needs a persisted-kind migration and duplicate adapters, and it still has to handle `agent` repointing. The user must confirm, and confirm that this supersedes Phase 4 of the 2026-09-28 plan.
- **D2: support both hosts or Grok only?** **Settled: both,** for as long as Cursor ships the legacy CLI (L1 shows 2026.12.15 is available). Revisit when Cursor deprecates its channel.
- **Gate before Phase 2/3:** the Phase 0 results are recorded. No feature may be claimed for Grok without runtime evidence (plan guide, "Phase Guidance").
- **Gate with the subagents thread:** do not regenerate `effect-acp` here. If Phase 2 needs new schema types before that plan lands, coordinate with its owner first.
- **Risks:**
  - The feature-flagged switch (L2) can repoint `agent` without the user noticing, so status must show which host is in use.
  - Grok's auto-update can change behaviour mid-session; mitigated by `--no-auto-update`.
  - The `x.ai/*` extensions are undocumented and may change.
  - The legacy dashboard endpoint is undocumented.
  - Using third-party models through Grok costs extra (F7); the UI must not suggest they are free.

## Progress Log

**23 December 2026: Phase 1 and the Phase 4 naming work implemented (uncommitted).**

New files:

- `apps/server/src/provider/Layers/Cursor/Provider.host.ts`: host detection and the cached `--version` probe.
- `apps/server/src/provider/Layers/Cursor/Adapter.startSession.errors.ts`: maps the Grok `authenticate` timeout to an `auth-or-quota` sign-in error.

Changed files:

- `acp/CursorAcpSupport.ts`: host-aware spawn, auth id and Grok authenticate bound.
- `Provider.ts`, `Provider.about.ts`, `Provider.discovery.ts`: host-aware status, messages and endpoint warning.
- The fake agent in the text-generation tests now answers `--version`.
- Display name "Grok Build" in contracts, the recovery toast and usage labels. Provider order is derived from names, so Grok Build now sorts after Devin.
- Web settings strings and the provisioning recipe. The recipe policy forbids piped installers, so it uses a "See vendor docs" line.
- Terminal detection of `grok`, `gork` and `agent-host`.

Checks:

- Focused Vitest: server 21 files / 181 tests; web 5 / 49; contracts 1 / 4; web browser usage tests 3 files.
- Package typechecks: `@bigbud/server`, `@bigbud/web` and `@bigbud/contracts` all pass (the server needs `NODE_OPTIONS=--max-old-space-size=12288`).
- `oxfmt`/`oxlint` on the changed files: clean. No file is over 400 lines.

**Review round 1 (23 December 2026), fixed:**

- Unrecognised `--version` answers are now cached as well.
- The probe is bounded at 5 s. The legacy CLI measured 0.9–1.4 s.
- Any `grok X.Y.Z` and any bare semver count as Grok.
- The status probe seeds the host cache.
- `authenticateTimeout` can no longer be overridden.
- The login commands come from one helper.
- The remaining user-visible "Cursor Agent" strings were renamed.
- Terminal detection includes `/.grok/`.
- The recipe keeps `["agent"]`, with the reason recorded.
- New tests cover the cache, seeding, the timeout fallback and the endpoint warning.

Verified with a free probe: an `agent` symlink to Grok's `agent-host` prints the Grok version and accepts `--no-auto-update agent stdio` (review issue 10).

Server checks after the round: 21 files / 187 tests pass, and the typecheck passes.

**Phase 0 on macOS, and the first Phase 2 fixes (23 December 2026, uncommitted).**

- Phase 0 ran signed in, in the isolated home, with 11 short paid prompts. The record is in `/Users/youpele/DevWorld/bigbud/docs/validation/2026-12-23-grok-build-acp-qualification.md`. A1, A2, A3 and A5 are settled; A4, `session/cancel`, Windows and Linux are still open.
- The most important finding: Grok asks questions only through `_x.ai/ask_user_question`. bigbud answered "method not found", so the tool failed and the model carried on without the user's answer.
- Fixed: the `_x.ai/ask_user_question` handler (new `acp/GrokBuildAcpExtension.ts` and tests) and the access for the `default` mode (new `Layers/Cursor/Provider.modes.test.ts`).
- Review round 2 fixed four issues:
  - bigbud's picker sends a plain multi-select as one comma-joined string of option ids, which is now split and mapped to labels;
  - question ids that collide get a `#n` suffix;
  - option labels are trimmed and blank ones dropped, to fit the user-input contract;
  - a request with no question bigbud can show is declined at once instead of waiting until the turn is interrupted.
- Not fixed, and also true of Cursor questions before this change: if the handler fiber is interrupted (rather than cancelled), no `user-input.resolved` event is sent. The "unknown pending request" error is also still labelled `cursor/ask_question`.
- Checks:
  - focused server Vitest: 22 files / 156 tests pass;
  - the `@bigbud/server` typecheck passes;
  - `oxfmt --check` and `oxlint` are clean on the 37 changed files, and none is over 400 lines.

**Remaining phases (23 December 2026, uncommitted; the user chose to finish before committing).**

User decisions: use the saved remote hosts for Windows and Linux; test A4 with one copied real chat; build usage from the Free output, tolerating missing fields; finish the work, then commit.

- **Phase 0:** A4 and `session/cancel` were verified (see the validation record). **Decided 23 December 2026: ship with macOS-only live evidence; Windows and Linux stay unverified until a desktop machine is to hand.** Why there was no host: the saved bigbud remote hosts are all Linux servers (`wordsmith-hetzner`, `dev-1`, `clawded`) and none is Windows. Installing a 329 MB test binary on those servers needs the user's say-so.
- **Phase 3, done:**
  - new `Layers/Cursor/Provider.usageLimits.grok.ts` runs `--no-auto-update usage --json` (15 s bound) and maps it to the new `grok-cli` usage source (contracts and web label updated);
  - `weekly`, `monthly` and `null` periods become `seven-day`, `monthly` and `rolling` windows;
  - pay-as-you-go cents become dollars;
  - a non-`ok` status, or a missing field, becomes "unavailable" or is left out, never zero;
  - the host comes from the status probe's version; a manual refresh resolves it from the binary;
  - the legacy dashboard reader still serves the legacy CLI;
  - `withProviderUsageLimits` is now shared by the HTTP and CLI readers.
- **Phase 4, done:**
  - **Maintenance crate:** the `~/.grok/downloads/agent-host-<version>-<platform>` layout. Launchers `agent`, `grok`, `gork`, `agent-host` and `cursor-agent` are recognised. Releases come from `https://x.ai/cli/unified/latest`, and an alpha feed is refused (`custom_channel`). `grok 2.0.25 (…)` version lines are read, and the Grok process names are added. Cursor's native route stays `not_yet_proven` until an update qualification run.
  - **Desktop usage scan:** reads `$GROK_HOME/agent-host/sessions/*/usage.json` under the same provider, with cache reads and writes counted inside input.
  - **Skills discovery:** `.grok/skills` and `$GROK_HOME/skills`.
  - The icon is unchanged, because no official asset exists.
- **Phase 5, done:**
  - Grok hosts use `resumeFailurePolicy: "fail"`, and an agent refusal while resuming gets an explicit message (`grokBuildResumeFailedDetail`). The legacy CLI keeps its fresh-session fallback, so its behaviour is unchanged.
  - The session start resolves the host once (cached).
  - Host detection now also survives a spawner crash.
  - Recording the host in resume cursors was not needed: A4 holds, and the host is detected at runtime.
- **Checks:**
  - focused Vitest: server Cursor, ACP, text generation, usage and discovery files, all passing; desktop usage, 4 files / 22 tests;
  - `cargo fmt --check`, `cargo clippy -D warnings` and `cargo test -p bigbud-maintenance` (90 tests) pass;
  - typechecks pass for `@bigbud/server`, `@bigbud/contracts`, `@bigbud/web` and `@bigbud/desktop`;
  - `oxfmt` and `oxlint` are clean on every changed file, and no changed file is over 400 lines.
- **Review round 3, fixed:**
  - the Grok usage reader caches a read for 60 s (a failure for 15 s) and keeps the last good values as `stale` after a failure (`failedUsageLimits` is now shared with the dashboard reader);
  - the resume-failure message no longer covers sign-in refusals (`-32000`);
  - an interrupted host check at session start now releases the workspace session;
  - the Grok channel is read from `[cli] channel` instead of a text search;
  - the desktop scan reads the newest sessions first, caps a file at 1 MB, and drops a turn whose cache exceeds input when no total is given;
  - `GROK_HOME` is resolved by one helper (`@bigbud/shared/grokHome`).
- **Left as is:**
  - The Rust maintenance crate reads only `~/.grok`, because its environment is an allowlist; a custom `GROK_HOME` install is simply not recognised.
  - The process-name list leaves out the generic `agent`.
- **Checks after round 3:**
  - focused Vitest: server 39 files / 256 tests, desktop 18 / 92, web 17 / 138, contracts 17 tests, shared 1;
  - Rust crate: 91 tests, Clippy and fmt clean;
  - typechecks pass for server, contracts, shared, web and desktop;
  - `oxfmt` and `oxlint` are clean, and no file is over 400 lines.
- **Plan-compliance review (23 December 2026), fixed before the commit:**
  - **Break fixed:** on Grok, bigbud's default `claude-sonnet-4-5`, text generation's `claude-haiku-4-5`, and the saved Claude model of an existing Cursor thread were all rejected (`-32602 Cannot use this model`), so new threads, old threads and commit/title generation failed. Grok now keeps its current model when the requested one is not advertised (sessions, turns and text generation); the legacy CLI is unchanged. Tests: `acp/CursorAcpSupport.modelSelection.test.ts` and a `grok` mode in the text-generation fake agent.
  - A signed-out Grok in text generation now gets the same "run `grok login`" message as sessions.
  - A Grok case in `Provider.status.test.ts` (host passed to discovery, version, subscription label); a recipe test (`recipes/cursor.test.ts`).
  - `binaryPath` and `apiEndpoint` doc comments in the settings schema; import order in `Provider.usageLimits.ts`.
- **Deferred, recorded rather than built:**
  - **Host indicator:** the status shows the CLI version (`2.0.25` versus `2026.MM.DD-hash`), the "Grok Build …" subscription label when the CLI reports a plan, and the `grok login` / `agent login` messages. A dedicated "host: Grok Build / legacy Cursor CLI" line is a follow-up.
  - **Capability probe:** the per-model capability probe runs unchanged on Grok. It was not separately exercised on a multi-model plan; the Free plan offers one model.
  - **Legacy `latestStatus` note:** not added; no end-of-channel announcement exists yet.
  - **Settings browser test:** not added; the label is plain text covered by the web unit tests, and a browser run needs Playwright.
  - The subagents plan should note that `providerSubagents.capabilities.ts:136` describes only the legacy CLI.
- **Follow-up found:** status probes leave one ACP session folder per refresh (about 321,000 under `~/.cursor/acp-sessions` on this machine); Grok keeps them as well. Closing probe sessions is a separate fix.

## Testing And Validation

- **Focused Vitest only.** Per `AGENTS.md`, never run `bun test`. For example: `bun run --cwd apps/server vitest run src/provider/acp/CursorAcpSupport.test.ts src/provider/Layers/Cursor/Provider.about.test.ts src/provider/Layers/Cursor/Provider.status.test.ts src/provider/Layers/Cursor/Adapter.startSession.test.ts src/provider/Layers/Cursor/Adapter.startSession.extensions.test.ts src/git/Layers/CursorTextGeneration.lifecycle.test.ts`, plus the new test files.
- **Contracts/web:** focused tests for any changed descriptors. Run browser tests via `bun run --cwd apps/web test:browser <file>`.
- **Rust:** `cargo fmt` / `cargo clippy` / `cargo test -p bigbud-maintenance`, scoped to the crate.
- **Formatting, lint and types:** explicit file paths for `oxfmt` and `oxlint` (guard against empty file lists), plus the package typechecks for `@bigbud/server`, `@bigbud/web` and `@bigbud/contracts`. Ask before any repo-wide run.
- **Every new or edited file must stay at or under 400 lines.** `Provider.ts` (320) and `Adapter.startSession.ts` (339) are close, so put new logic in new dot-files.
- **Manual (live, user-approved):** the Phase 0 matrix, then a re-run after implementation on macOS, Windows and Linux:
  - status probe;
  - model list;
  - two turns;
  - interrupt;
  - resume of a legacy thread;
  - signed-out error;
  - endpoint warning;
  - usage panel.

## Acceptance Criteria

- With only the legacy CLI installed, behaviour and tests are unchanged.
- With Grok 2.x installed (`agent` or `grok` as binary):
  - the status shows "Grok Build", its version and the correct sign-in state;
  - sessions start, run, interrupt and stop;
  - models are listed;
  - `apiEndpoint` produces a warning, not a failure.
- A legacy Cursor thread either resumes on Grok, or fails with the explicit message, and never starts fresh silently.
- Usage limits show Grok plan data from `grok usage --json` (weekly, monthly or rolling, as reported), or "unavailable" with a reason.
- No `subagents` capability is sent until the subagents follow-up lands.

## Open Questions

1. ~~D1/D2~~ Answered: one provider, both hosts, supersedes the 2026-09-28 Grok part.
2. ~~Name~~ Answered: plain "Grok Build". Still open: is there an official Grok Build icon asset to use?
3. ~~Paid prompts / isolated sign-in~~ Answered: yes. ~~Windows and Linux machines~~ Answered: skipped for now; macOS evidence only.
4. Should a bigbud note or Kanban card track this? The workspace tools were not ready during research.
5. When Cursor ends the legacy channel, should bigbud drop legacy support or keep it read-only for old threads?

## Research Artefacts

These are throwaway files and not part of the repository:

- `/tmp/grokdocs/*.md` and `/tmp/grokdocs/changelog.txt`: the fetched docs.
- `/tmp/grok-dl/script/install.sh`: the installer, read but not run.
- `/tmp/grok-dl/bin/agent-host-2.0.25-macos-aarch64`: the sha256-verified binary.
- `/tmp/grok-dl/probe/init.mjs`: the ACP `initialize` probe.
- `/tmp/grok-dl/home`: the isolated `GROK_HOME` used for the signed-in Phase 0 probes.
- `/tmp/grok-dl/probe/setmodel.mjs`: the probe showing Grok rejects unlisted model ids.
