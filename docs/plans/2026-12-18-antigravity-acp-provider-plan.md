# Antigravity Provider: Lean Adaptation Of Upstream t3code Via `agy acp`

**Date:** 18 December, 2026
**Created:** 2026-12-18 19:31 CET
**Last modified:** 2026-12-21 CET (Phase 0a and 0b run on `agy` 1.6.1; evidence in [the qualification record](../validation/antigravity-acp-qualification-2026-12-21.md); assumptions, D3, D7 and Phases 2b–3 updated to match. Earlier the same day: review findings folded in, Phase 0 split into free and billable parts, skill discovery brought into scope, terminal detection landed)
**Status:** Proposed (draft). Phase 0 ran on 21 December 2026: D3 is settled as (a); G6, G7, G10 and G12 are partial and G13 is untested, so the USER DECISION NEEDED items in Open Questions must be answered before Phases 1, 3, 4 and 5. Phase 2a and Phase 2b can start now.
**Owner:** bigbud server, contracts, and provider UX
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected branch and commit:** bigbud `dev` at `663c6f755b`. The worktree contains other threads' uncommitted work and has kept moving: on 21 December 2026 `dev` was at `1dfe5873e70`, so every bigbud path and line reference below must be re-checked before the phase that uses it. Upstream `pingdotgg/t3code` `upstream/main` is at `3786c7d240` (2026-12-18).

## Summary

Add Google Antigravity as an optional provider with the id `antigravity`. bigbud runs the user's own Antigravity CLI as `agy acp` and talks to it over Agent Client Protocol (ACP), the same way Cursor and Devin work.

Upstream t3code already ships a mature Antigravity provider. This plan adapts that provider's proven behaviour to bigbud's architecture and trims it to a lean first release:

- **Process and sign-in:** the agent runs in a private profile that bigbud owns. bigbud never handles sign-in tokens.
- **Workspaces:** local only.
- **Defaults:** disabled by default, registered through the optional provider seam.
- **Features:** chat, streaming, approvals answered from the thread's access mode, Antigravity's own questions, plan mode and plans, model and thinking level selection, the bigbud orchestration tools, and Antigravity skills discovered automatically like other providers' skills (D7).

Upstream's managed CLI install, in-app sign-in, usage tracking, text generation, subagent transcripts and SQLite log reading are left behind. Skills are kept, in a reduced form (D7).

Upstream's code cannot be copied:

- It is built on `@t3tools/provider-acp`, `provider-core`, the `Drivers/` registry and `orchestration-v2`.
- It uses Effect 4.2.0 (bigbud is on `4.0.0-beta.43`).
- Several of its files are over 1,000 lines.

Each piece is therefore rewritten against bigbud's shared ACP runtime and the Devin adapter template, following the `@fork-upstream-adapter` workflow (read, understand, adapt, verify).

## Related Work

- Bigbud note or Kanban card: none identified. The work came from a chat request on 18 December 2026. Add a link if a card is created.
- [Provider integration checklist](/Users/youpele/DevWorld/bigbud/docs/decisions/2026-10-20-provider-integration-checklist.md). Authoritative for what "integrated" means. Section 1 requires updating it when a provider is added.
- [Fork upstream adapter agent](/Users/youpele/DevWorld/bigbud/.opencode/agents/fork-upstream-adapter.md). `AGENTS.md` requires it for upstream-derived work.
- Upstream source: `upstream/main` at `3786c7d240`. There are 46 Antigravity files, starting with t3code #9348 on 2026-09-03. The main ones:
  - `apps/server/src/provider/Drivers/AntigravityDriver.ts`
  - `apps/server/src/provider/acp/AntigravityAcpSupport.ts`, `AntigravityConfig.ts`, `AntigravityProtocol.ts`, `AntigravitySessionFiles.ts`
  - `apps/server/src/provider/AntigravityProvider.ts`, `antigravityAuthSupport.ts`
  - `apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts`
  - `packages/effect-acp/test/fixtures/antigravity-initialize.json`
  - `docs/user/providers-antigravity.md`

  Read any of them with `git show upstream/main:<path>`.

- Upstream analysis report (19 December 2026): `/tmp/ag-upstream-report.md`. It is temporary, so everything this plan depends on from it is copied below with upstream file and line references.
- Earlier decision `docs/plan/devin-antigravity-integration.md` (deleted; readable with `git show 3dd954ddfbe:docs/plan/devin-antigravity-integration.md`). It recommended waiting until Antigravity exposed ACP, which it now does.
- [Droid, Cline and Grok Build rough plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-09-28-droid-cline-grok-build-provider-integration-rough-plan.md). Takes the same ACP-first approach and records the shared `session/load` fallback problem.
- Antigravity docs and terms (read 18 December 2026):
  - https://antigravity.google/docs/cli/acp/
  - https://antigravity.google/docs/cli/reference/
  - https://antigravity.google/docs/cli/modes/
  - https://antigravity.google/docs/permissions/
  - https://antigravity.google/docs/mcp/
  - https://antigravity.google/docs/install/
  - https://antigravity.google/docs/models/
  - https://antigravity.google/terms/
- CLI changelog: https://raw.githubusercontent.com/google-antigravity/antigravity-cli/main/CHANGELOG.md

## Problem

bigbud has no Antigravity provider. The only traces are:

- An "Open in Antigravity" editor entry (`packages/contracts/src/workspace/editor.ts:95`), which launches `agy` as an editor.
- An `AntigravityIcon` (`apps/web/src/components/Icons.tsx:135`).

Users with a Google AI plan cannot run Antigravity's agent in bigbud threads.

Antigravity's terms (section 6):

- **Allowed:** "wrapping it with a third-party user interface (e.g., via agent client protocol)", and using the CLI headless.
- **Forbidden:** using its OAuth tokens directly in third-party software, and using the harness as a raw model proxy.

So bigbud must drive the real `agy` process and must never read or copy its credentials.

Two facts from research change how the earlier draft would have worked:

- **Discovery would damage the user's history.** A session opened with no prompt in the user's own `agy` profile is saved to their conversation list. One report saw it evict their ten oldest conversations. Model discovery in the user's profile would cause real data loss.
- **Antigravity's own questions look like permission requests.** Their tool call id starts with `interaction_`. Any automatic approval, such as Devin's full-access mode, would answer the agent's questions without asking the user.

Upstream solved both problems. This plan carries those solutions over.

## Goals

- A user who has `agy` installed can enable Antigravity, sign in once (decision D3), pick Antigravity and one of its models in the composer, and hold a multi-turn conversation in a local project.
- Assistant text, thinking, tool calls and Antigravity's checklist (shown as a plan) stream through canonical runtime events. Each turn has exactly one terminal outcome.
- Permission requests honour the thread's access mode, which bigbud applies live. Antigravity's own questions always reach the user. Stop works while running and while waiting for approval or an answer.
- Conversation continuity matches Cursor and Devin, with one difference: native context also survives an access-mode change and a live-session revive (D5). A thread never silently continues on an empty native session.
- The bigbud orchestration MCP tools are available to the agent.
- The user's own `agy` profile, conversation list, settings and credentials are never written or read.
- These states are reported distinctly and do not block server startup or other providers:
  - the CLI is missing;
  - `agy` is the IDE launcher rather than the CLI;
  - the CLI version is unsupported;
  - the user is signed out.
- Every surface not delivered is declared unsupported in code, hidden or disabled in the UI, and covered by a negative test.

## Non-Goals

Each item gives its reason, and where it comes from upstream, whether it is left behind or deferred.

- **Remote workspaces and remote provider runtimes.** Local runtime with a local workspace only.
- **Managed CLI install or update** (upstream `AntigravityInstallation.ts`, `antigravityCliRelease.ts`; about 2,000 lines). Provisioning Decision 6 (`apps/server/src/provider-provisioning/recipe.ts:1-9`) says bigbud reuses user-installed tools. Left behind.
- **In-app Google sign-in** (upstream `AntigravityAuth.ts`, `antigravityCallback.ts`, and the code-login parts of `AntigravityDriver.ts`; about 1,100 lines plus new RPC, contracts and UI). bigbud has no provider-auth infrastructure. Sign-in follows D3. Deferred.
- **API-key, Vertex and `agent-platform` sign-in.** Only `oauth-personal`.
- **Internal text generation, learning and scheduling** through Antigravity (upstream `AntigravityTextGeneration.ts`). Left behind.
- **Usage and quota** (upstream `antigravityUsageLimits.ts`, `AntigravityUsage.ts`, `antigravityUsageReader.ts`). The quota probe copies the token file, which bigbud must not do. Left behind.
- **Native subagent transcripts, rewind, fork and steering** (upstream `AntigravityChildWork.ts`, steer boundary). Left behind.
- **Reading agy's SQLite conversation log to classify failures** (upstream `AntigravityTurnOutcome.ts`, `AntigravityPromptFailure.ts`). v1 maps only `stopReason: "refusal"`. Deferred.
- **Client file reads and read repair** (upstream `AntigravityClientFiles.ts`). v1 advertises `readTextFile: false`. Deferred.
- **Edit diff hunks** (upstream `AntigravityEditLocation.ts`, which needs the npm package `diff`). The checkpoint diff still works. Deferred.
- **Rules and MCP config from `~/.gemini`.** v1 does not link the user's `AGENTS.md`, `GEMINI.md`, `config/rules` or `config/mcp_config.json` into bigbud's profile. Deferred. Skills are in scope (D7).
- **Agent Plugins and agy's bundled skills.** Upstream also lists skills from plugin manifests and from agy's unpacked `builtin/skills` (`Drivers/AntigravitySkills.ts:531-612`). v1 discovers only the plain skill directories in D7. Deferred.
- **Native `auto` and `accept-edits` modes, and `allow_always` replies.** See D4.
- **Appending a system prompt through `_meta.antigravity.systemPrompt.append`.**
- **An idle-process timeout.** Upstream stops idle processes after 30 minutes. bigbud's normal session lifecycle applies in v1; this is noted as a risk.
- **Terminal agent lifecycle hooks for `agy`.** Terminal detection (logo and thread naming) is separate and has already landed; see Current State.
- **Driving the Antigravity desktop app or IDE, headless `agy -p`, or the Python SDK.**
- **Refactoring the Cursor adapter.**

## Decisions

The user chose to adapt upstream's provider at lean scope. The decisions below follow upstream's evidence and were made by default; the user can overturn them (see Open Questions). Each upstream claim was read in upstream code at `3786c7d240`.

**D1. Use the user's own `agy`.**

- bigbud finds it through the `binaryPath` setting, defaulting to `agy` on PATH. There is no managed install.
- From upstream it borrows only the probe that tells the CLI apart from the IDE launcher: `agy --version`, then `agy acp --help` (upstream `AntigravityInstallation.ts:186-190`, `:777-801`, `:841-866`).

**D2. Run the agent in a private bigbud profile.**

- **Location:** `<ServerConfig.stateDir>/providers/antigravity/default`, created with mode 0700.
- **Spawn:** `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp`, with `GEMINI_HOME=<profile>` in a controlled environment (upstream `antigravityAuthSupport.ts:203-245`, `:718-742`, `:763-790`).
- **Effect on the user's data:** discovery and conversations never touch the user's `~/.gemini` history.
- **Consequence to document:** the user's own `agy` allow and deny rules, conversation list, skills and rules do not apply inside bigbud.

**D3. Sign in without bigbud handling tokens.** Phase 0 chooses one of two options:

- **(a) Shared keyring (preferred).** Run the private profile without forcing file token storage, and rely on agy keeping one keyring entry for all profiles.
  - This is upstream's own comment at `antigravityAuthSupport.ts:228-230`: the 1.5 CLI "keeps Google sign-ins in one OS keyring entry for every profile".
  - Upstream deliberately disables this behaviour (commit `e701838484`); bigbud would rely on it.
  - The user's existing `agy login` then works with no sign-in step in bigbud.
- **(b) Terminal sign-in (fallback).** Set `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`.
  - The provider card shows the exact command `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp --login`, with the matching environment, for the user to run in a terminal.
  - The user completes agy's own link-and-code flow. bigbud never sees the code or reads the token file agy writes into bigbud's profile.

In both options bigbud never reads, copies or parses credentials. If neither works on a platform, Antigravity is not offered on that platform.

**Outcome (Phase 0, 21 December 2026): D3(a).** On macOS arm64 with `agy` 1.6.1, `authenticate {methodId:"oauth-personal"}` in a fresh private profile without file token storage succeeded silently in about 1 second (G3, [evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g3-sign-in-a3-a4-a5--pass-d3a)). D3(b) is the documented fallback and was not exercised.

**D4. Access-mode mapping follows upstream.**

- **Native mode:** bigbud always selects native `default`, or native `plan` for the plan interaction mode. Upstream comment at `AntigravityAcpSupport.ts:233-236`: "The agy CLI rejects `yolo` and `auto_edit`, and sessions without native Auto reject `auto`. Those stay in `default`, where it asks before acting and T3 answers from the live runtime policy, so permission changes apply on the next turn without a restart."
- **Permission requests:** bigbud answers each one from the thread's current access mode (bigbud has three: `approval-required`, `auto-accept-edits`, `full-access`; `packages/contracts/src/constants/runtime.constant.ts:8`), judged on the whole request, not only its tool call (upstream treats a request whose `subject` is a command as execute, `clientPolicy.ts:304-311`):
  - `approval-required`: ask the user.
  - `auto-accept-edits`: allow edit, delete and move requests whose changed paths are all inside the workspace. Ask for everything else, including commands.
  - `full-access`: allow once.
  - Reads: always allowed.
- **Questions:** Antigravity's own questions are never answered automatically.
- **Never in v1:** native `auto` or `accept-edits`, or an `allow_always` reply. Upstream source: `clientPolicy.ts:117-183`, `:257-317`. This replaces the earlier draft's native `accept-edits` mapping.
- **Difference from upstream:** upstream applies an access-mode change live, without restarting agy. bigbud's reactor always restarts the session when the access mode changes, and `ProviderSendTurnInput` (`packages/contracts/src/orchestration/provider.ts:70-83`) carries no runtime mode. So v1 keeps the restart and relies on D5. A live switch would avoid relaunching agy (about 1 GB unpacked each time) on every toggle, but it needs a new adapter method, a reactor capability and a contract change. See Open Questions.

**D5. Keep a resume cursor and resume through `session/resume`.**

The reason is a gap in the reactor:

- The reactor restarts a live session when the access mode changes (`apps/server/src/orchestration/Layers/ProviderCommandReactorSessionOps.ts:174-240`).
- While a session is active, it rebuilds context from the transcript only when the workspace changed (`ProviderCommandReactorSessionOps.context.ts:30-36`).
- With `sessionRecovery: "fresh-restart"`, `ProviderService.startSession.ts:104-111` drops the cursor. Every access-mode change would then silently continue on an empty native session.

How this works:

- The adapter stores `resumeCursor{schemaVersion, sessionId}`.
  - Any start that is not explicitly fresh reuses the saved cursor (`ProviderService.startSession.ts:104-111`), through `session/resume`.
  - Upstream comment: "Loading history replays tool calls; resume avoids replay" (`AntigravityAdapter.ts:397-398`).
  - Before resuming, the adapter stops any process it still owns for that thread, as Devin does (`Layers/Devin/Adapter.startSession.ts:85-87`), so two agy processes never hold one session.
- Resume uses the strict failure policy, and a resume failure is returned as `session-dead`. What happens next depends on where the restart came from:
  - **The user changes the access mode** (`ProviderCommandReactorHandlers.runtimeMode.ts:7-33`, `processRuntimeModeSet`). The restart runs immediately, outside turn-start recovery. On failure, the handler puts back the previous session status and the mode change fails; there is no revive and no recovery activity. The adapter session is gone, so the next send finds no active session and starts fresh with the transcript replayed (`context.ts:38-41`). Context is kept through the replay, but the next turn carries no recovery activity.
  - **A turn starts** (`ProviderCommandReactorSessionOps.send.ts:144`, inside `withTurnStartRecovery`). `session-dead` runs the existing revive-then-fresh-replay steps (`recovery.turnStart.ts:150-190`), and `recoverDeadSession` records a recovery activity.
- After a stop or a server restart, continuity is the same as Cursor and Devin: a fresh session with the transcript replayed and no recovery activity. `antigravity` is not added to `FRESH_REPLAY_EXCLUDED_PROVIDERS`.
- The reactor already drops the cursor when the workspace changes (`ProviderCommandReactorSessionOps.ts:219-222`). That covers upstream's "never resume in another checkout" rule (`AntigravitySessionFiles.ts:153-167`).
- agy resumes an interrupted session by itself at startup, before the client's MCP servers are attached. Upstream cancels that resumed turn first (`AntigravityAdapter.ts:400-402`, `cancelResumedSessionBeforeRestartContinuation`), and bigbud does the same (Phase 3).

**D6. Version floor.**

- Refuse versions below 1.5.26, the first with eager MCP and client MCP servers through `call_mcp_tool`.
- Warn below 1.5.30, which fixed ignored permission rules.
- Upstream's hard floor is 1.5.1 (`AntigravityConfig.ts:26-33`). bigbud does not add branches for 1.5.1–1.5.25.
- **Tested-up-to version.** The research was done on 1.5.x, and the CLI installed here is already 1.6.1. The provider records the newest version Phase 0 and Phase 5 actually exercised. A newer CLI still runs, with a warning that says "not yet tested with bigbud" and names the tested version. Re-running the qualification script (Phase 0) raises the tested version.

**D7. Skills are discovered automatically, like other providers.** (User decision, 21 December 2026.)

Two things must both be true, or bigbud would list skills the agent cannot use:

- **bigbud lists them.** Antigravity gets entries in bigbud's file-based discovery registry (`apps/server/src/provider/Layers/DiscoveryRegistry.descriptors.ts`), the same mechanism Devin, Cursor, Pi and the others use. The roots follow upstream (`Drivers/AntigravitySkills.ts:28-36`, `:329-332`, user docs lines 43-44):
  - project: `.agents/skills`, `.agent/skills`;
  - user: `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`.

  Upstream also lists project `.gemini/skills`. Phase 0 (G12) showed that `agy` 1.6.1 does not load it in a private profile, so it is not listed.

  `~/.agents/skills` is not a global root for agy unless the user lists it in a `skills.json`, so it is not listed for Antigravity.

- **The agent can load them inside the private profile (D2).** Project skills live in the workspace, so they should load unchanged. Global skills live in the user's `~/.gemini`, which the private profile does not see. bigbud therefore writes `<profile>/config/skills.json` pointing at the user's two global skill roots, as upstream does (`Drivers/AntigravitySkills.ts:506-515`). This reads skill folders only. It never touches credentials, settings, history or rules, and it does not write into `~/.gemini`.

Phase 0a verified both (G12, [evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g12-skills-a13--partial)): a skill referenced from `<profile>/config/skills.json` as `{"entries":[{"path":"<absolute root>"}]}` is listed, and so are project skills in `.agents/skills` and `.agent/skills`. Skills reach the client as `available_commands_update` entries `{name, description}`.

`.gemini/skills` is also the Gemini CLI's project skill folder. Because agy 1.6.1 does not load it inside the private profile, bigbud does not list it for Antigravity in v1.

**D8. Platform claim.** v1 claims macOS only. Windows and Linux are claimed only after the keyring sign-in (D3), binary resolution, path quoting and process termination have been exercised on them in Phase 5. On an unclaimed platform the provider card says so.

## Plan Assumptions

Phase 0 verified each assumption on 21 December 2026 (`agy` 1.6.1, macOS arm64). The earlier evidence column is in this file's git history.

| #   | Assumption                                                                                                                                               | Verified by | Phase 0 result (21 December 2026)                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | `agy acp` speaks ACP v1, and bigbud's `effect-acp` decodes its `initialize` response                                                                     | G1          | **Verified.** Protocol 1; `initialize`, `session/new`, `session/resume` and `session/request_permission` decode with bigbud's schema. Agent name is `Antigravity ACP Server`, not upstream's `antigravity-acp` ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g1-initialize-decodes-binary-is-the-cli-a1-a11--pass))                                       |
| A2  | `--gemini-dir <profile> --app-data-dir antigravity-acp` with `GEMINI_HOME` isolates all of agy's state in bigbud's profile                               | G2          | **Verified.** All writes under the profile; the user's conversation list unchanged ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g2-state-stays-in-the-profile-a2--pass))                                                                                                                                                                                 |
| A3  | With D3(a), a private profile without forced file storage reuses the user's keyring sign-in                                                              | G3          | **Verified.** Silent `authenticate` in 0.7–1.1 s ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g3-sign-in-a3-a4-a5--pass-d3a))                                                                                                                                                                                                                            |
| A4  | With D3(b), `agy acp ... --login` works from a terminal and stores the sign-in in the profile                                                            | G3          | **Not tested** (D3(a) passed) ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g3-sign-in-a3-a4-a5--pass-d3a))                                                                                                                                                                                                                                               |
| A5  | `authenticate {methodId:"oauth-personal"}` must precede `session/new`; signed out returns `-32000`                                                       | G4          | **Partly refuted.** Signed in, `session/new` works without `authenticate`. Signed out, `session/new` returns `-32000`; `authenticate` hangs unless the fake `SSH_CONNECTION` is set, then returns `-32603` "No browser is available here" ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g4-signed-out-behaviour-a5--partial-prescribed-fallback-applies)) |
| A6  | Config option ids are `model`, `thought_level` and `mode`, and `set_config_option("mode", …)` (bigbud's `setMode`) switches between `default` and `plan` | G5          | **Verified.** `session/set_mode` also works; `accept-edits` and `auto` are accepted, `yolo` is rejected ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g5-config-options-and-modes-a6--pass))                                                                                                                                                              |
| A7  | Permission options are only `allow`/`allow_once` and `deny`/`reject_once`; questions arrive with a `toolCallId` that starts with `interaction_`          | G6          | **Options verified; question shape refuted.** Questions arrive as an `elicitation/create` form request, and only when the client advertises `elicitation.form`; otherwise agy prints them as text ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g6-permission-options-and-questions-a7--partial-prescribed-fallback-applies))                             |
| A8  | `_meta.antigravity.eagerMcpServers: ["bigbud_orchestration"]` on `session/new` exposes bigbud's tools directly                                           | G7          | **Partly verified.** Accepted; agy connects and lists the server's tools at `session/new` with or without it. No tool call observed yet ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g7-eager-mcp-a8--partial))                                                                                                                                          |
| A9  | `session/resume` with a saved id restores context without replaying history; an unknown id returns `-32002`                                              | G8          | **Context verified; error code refuted.** An unknown or deleted id returns `-32603` "Failed to read session …" ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g8-resume-a9--pass-with-a-different-error-code))                                                                                                                                             |
| A10 | Deleting a probe session's files from bigbud's profile is safe and complete                                                                              | G9          | **Verified.** A probe has only `conversations/<id>.db` and `brain/<id>/`; no `.meta` is written ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g9-probe-session-deletion-a10--pass))                                                                                                                                                                       |
| A11 | `agy` on PATH may be the IDE launcher; the `acp --help` probe tells them apart                                                                           | G1          | **Verified** for the CLI (no IDE launcher was available to test) ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g1-initialize-decodes-binary-is-the-cli-a1-a11--pass))                                                                                                                                                                                     |
| A12 | One `agy acp` process can serve several sessions, with `--process-per-session` giving each an isolated worker                                            | G11         | **Verified at idle.** Concurrent prompts not tested ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g11-process-model-a12--pass-at-idle))                                                                                                                                                                                                                   |
| A13 | In the private profile, project skills load unchanged and global skills load through `<profile>/config/skills.json`                                      | G12         | **Partly refuted.** `skills.json` and project `.agents/skills` and `.agent/skills` load; project `.gemini/skills` does not ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g12-skills-a13--partial))                                                                                                                                                        |
| A14 | A non-quota API failure can be told apart from a normal completion using only what arrives over ACP                                                      | G13         | **Not tested.** No cheap way to provoke one ([evidence](../validation/antigravity-acp-qualification-2026-12-21.md#g13-api-failure-shape-a14--not-tested))                                                                                                                                                                                                                         |

## Research Findings Carried Forward

Public sources (third-party captures, GitHub issues, Google's CLI changelog) and upstream code agree on the following. The current CLI is 1.6.1. Phase 0 confirms these on this machine.

- **Initialize:**
  - `loadSession`.
  - Prompt content: image, audio (from 1.5.27) and embedded context. Images are therefore admitted, with no attachment exclusion.
  - Session capabilities: `resume`, `close`, `load`, `list`, `fork` (from 1.5.23).
  - `mcpCapabilities.http` from 1.5.26.
- **Auth methods:** `oauth-personal`, `gemini-api-key`, `agent-platform`. `oauth-business` was dropped in 1.5.29.
- **Config options:**
  - Ids are `model`, `thought_level` and `mode`.
  - Model values are base ids such as `gemini-4-neon`.
  - Thinking levels (`low`, `medium`, `high`, `xhigh`) vary per model and can disappear.
  - Config is not restored after a load (#1460).
- **Permission options:** only `allow_once` and `reject_once`. There is no `allow_always`. Phase 0 confirmed the ids `allow` and `deny` on 1.6.1.
- **Questions (Phase 0, 1.6.1):** not permission requests. agy sends an `elicitation/create` form request, only to a client that advertises `clientCapabilities.elicitation.form`; otherwise it prints the question as agent text and ends the turn.
- **MCP:** from 1.5.26, client MCP servers load lazily through `call_mcp_tool` unless they are named in `_meta.antigravity.eagerMcpServers`.
- **Load and resume:** `session/load` replays history; `session/resume` does not. An unknown id returns `-32002`.
- **Open CLI bugs:**
  - Updates on an idle connection can be held until the next request (#1461).
  - Auto mode applies only on the next prompt (#1965).
  - Each launch unpacks about 1 GB. **Refuted on 1.6.1 macOS (Phase 0):** the binary is a single 300 MB file, a launch takes about 1 s to a ready session, idles at about 200 MB, and writes a 1 MB `builtin/` folder per profile.
  - agy keeps sending updates after a prompt returns, for background commands.
  - agy reports `run_command` as completed even when the shell exits non-zero (upstream `AntigravityProtocol.ts:1016-1227`).
  - agy creates empty `.gemini/skills` and `.agents/skills` directories in the workspace on start (upstream user docs). **Not seen on 1.6.1 (Phase 0):** the working directory stayed empty. Discovery should still treat an empty root as "no skills".
  - agy reports its checklist only as `Run update_steps` tool calls (upstream `AntigravityProtocol.ts:915-971`). Not seen in Phase 0's short prompts.
  - Quota exhaustion is the only failure agy reports as `stopReason: "refusal"`. Other API failures arrive as a chat message followed by `end_turn` (upstream `AntigravityTurnOutcome.ts:276`, `:382-483`).

## Current State

All paths are under `/Users/youpele/DevWorld/bigbud`.

**Provider identity.**

- Ten provider ids are defined in `packages/contracts/src/constants/provider.constant.ts:9-20`, with display names at `:22-34`.
- The "four providers" text in root `AGENTS.md` is out of date.

**Shared ACP substrate.**

- `packages/effect-acp/` is the ACP client and generated schema.
  - The client already has `resumeSession` and `closeSession` (`packages/effect-acp/src/client.ts:57-60`, `:234-235`).
  - The schema allows `_meta` on requests.
  - There is no `packages/effect-acp/test/fixtures/` folder yet.
- `apps/server/src/provider/acp/AcpSessionRuntime.ts`:
  - `AcpSpawnInput{command,args,cwd,env}` is at `:29-34`.
  - `env` is always merged over `process.env` (`:165`). There is no way to drop inherited keys, so an inherited `GEMINI_HOME`, `GEMINI_API_KEY` or `GOOGLE_*` would override the private profile.
  - `clientInfo` has `name` and `version` only (`:42-45`).
- `AcpSessionRuntime.start.ts`:
  - Runs `initialize`, then `authenticate` only when `authMethodId` is given.
  - Then runs `session/load` or `session/new`. Their payloads carry only `cwd` and `mcpServers` (`:196-200`, `:229-232`).
  - A failed `session/load` silently falls back to `session/new` (`:194-221`).
  - It never calls `session/resume`.
- `AcpSessionRuntime.methods.ts`:
  - `setMode` always calls `set_config_option("mode", …)` (`:250-261`).
  - The options returned by `set_config_option` are stored (`:203-207`), so per-model thinking levels can be read after `setModel` without an event drain.
  - `cancel` is fire-and-forget.
- `acpSessionEffort.ts` recognises the `thought_level` category.
- `orchestration-tools/orchestrationMcpBridge.session.ts` provides `prepareAcpThreadOrchestrationBridge`. The default server name is `bigbud_orchestration`.

**Closest existing provider: Devin** (`apps/server/src/provider/Layers/Devin/`).

- `Adapter.ts`: session map, locks, event PubSub, adapter shape.
- `Adapter.startSession.ts`: MCP bridge, ACP start, permission routing, and auto-approve in `full-access` (`:164-177`). That auto-approve would also answer Antigravity's questions.
- `Adapter.sendTurn.ts`: model and mode, text and image parts, turn events.
- `Adapter.helpers.ts`:
  - mode alias search, including `isPlanMode` (`:183`);
  - session config;
  - `selectAutoApprovedPermissionOption` (`:267`);
  - pending-request settlement.
- `Adapter.elicitation.logic.ts`: user-input requests.
- `Provider.ts` and `Provider.discovery.ts` discover models from a throwaway session in the home directory. That is safe for Devin and unsafe in the user's `agy` profile.
- The Cursor adapter has its own copies of the same helpers. A third copy would break the repository's no-duplication rule.

**Registration seams.**

- Core providers are wired by hand in `apps/server/src/server.providerLayers.ts`, `provider/Layers/ProviderAdapterRegistry.ts` and `provider/Layers/ProviderRegistry.ts`.
- Optional providers append an `OptionalProviderRegistration` (`provider/ProviderRegistration.ts:33-38`) in `provider/Layers/OptionalProviderComposition.ts` (74 lines).
  - Muse is the template (`provider/Layers/Muse/Composition.ts:21-79`, `packages/contracts/src/core/settings.muse.ts`).
  - Optional registrations get no native event logger.

**Per-provider tables.** These are exhaustive and checked by the compiler:

- `providerWorkloadSupport.ts`
- `providerSessionModelSwitch.ts`
- `providerSubagents.capabilities.ts`
- `providerRemoteWorkspaceConformance.ts`
- `ThreadOrchestrationTools.modelChoice.effort.ts`
- `provider-provisioning/recipes/index.ts`
- web `providerDescriptors.tsx`

Lists the compiler does not check are named in Phases 1, 3 and 4.

**Resume and recovery.**

- **Fresh replay:** `FRESH_REPLAY_EXCLUDED_PROVIDERS` (`orchestration/Layers/ProviderCommandReactorSessionOps.recovery.turnStart.ts:29-34`) contains only `opencodeV2` and `muse`. Other inactive threads start fresh and replay the transcript (`ProviderCommandReactorSessionOps.context.ts:18-42`).
- **Revive and fresh-restart:** revive uses the cursor unless the provider declares `"fresh-restart"`. CliProxy declares it (`provider/Layers/CliProxy/Adapter.ts:222`), and `ProviderService.startSession.ts:104-111` then drops the cursor.
- **Access-mode change:** restarts the session with the cursor (`ProviderCommandReactorSessionOps.ts:219-222`), and context is not rebuilt (see D5).

**Permission replies.** `acpPermissionOutcome` (`provider/acp/AcpAdapterSupport.ts:84-94`) returns the fixed ids `allow-once`, `allow-always` and `reject-once`. Antigravity uses `allow` and `deny`.

**Failure classes.** `orchestration/Layers/ProviderTurnFailureClassification.ts` treats typed process errors as `session-dead` unless the text matches the auth pattern (`:110-113`).

**Attachments.** A static shared policy (`packages/shared/src/providerAttachments.ts:14-16`) excludes only Muse.

**Text generation.** `git/Layers/RoutingTextGeneration.ts` returns "unsupported" for providers it does not list. No edit is needed.

**Provisioning.** Decision 6 (`provider-provisioning/recipe.ts:1-9`): only Copilot and Pi are provisioned by bigbud.

**File-size pressure.**

- `apps/web/src/stores/composer/actions.model.store.ts` is exactly 400 lines.
- `packages/contracts/src/core/settings.ts` and `apps/web/src/stores/composer/normalization.store.models.ts` are about 350 lines each.

**Skill discovery.** `provider/Layers/DiscoveryRegistry.descriptors.ts` (359 lines) lists, per provider, the project and user folders bigbud scans for skills and agents. The provider label type is `ServerDiscoveryProviderLabel` (`packages/contracts/src/server/server.providers.ts:271`). Antigravity has no entries.

**Terminal detection (landed 21 December 2026, uncommitted).** Running `agy` in a thread's terminal shows the Antigravity logo in the thread list, and its terminal titles can name the thread.

- It is a terminal-only identity: `"antigravity"` is in `TERMINAL_ONLY_AGENT_KINDS` (`packages/contracts/src/constants/terminal.constant.ts`), with a descriptor in `apps/server/src/terminal/terminalAgents.ts` and the icon in `apps/web/src/components/terminal/terminalAgentIcons.ts`.
- Not yet checked: whether `agy` sets a terminal title. Thread naming is proven only by the resolver tests.
- Phase 3 converts this to a provider-backed entry.

**Local environment.** `agy` 1.6.1 is installed at `/Users/youpele/.local/bin/agy` (since 20 December 2026). `agy --version` and `agy acp --help` confirm it is the CLI, not the IDE launcher. The running process is named `agy`. No ACP session has been opened, so no other live claim has been verified here.

## Upstream Port Map

Rules for every ported file:

- Keep it at 400 lines or fewer.
- Use `*Live` service names and `Effect.fn("name")` for named functions.
- No `@t3tools/*` imports.
- Rewrite for Effect `4.0.0-beta.43`. Check that `Effect.fn.Return`, `Schema.TaggedError` and `SubscriptionRef.modifySome` exist before using them.
- Rename `t3-code` to `bigbud` and the MCP name `t3-code` to `bigbud_orchestration`.

Phase 3 builds each row. Line references are to upstream `3786c7d240`.

| bigbud destination (under `apps/server/src/`)                                                                                    | Upstream source                                                                                                                                                                                                                      | What to keep                                                                                                                                                                                                                                                                                                                                                                                                                                                    | What to drop                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider/acp/AntigravityAcpSupport.version.ts`                                                                                  | `acp/AntigravityConfig.ts:10-33`; `acp/AntigravityAcpSupport.ts:89-128`                                                                                                                                                              | Version parsing (`v1.5.x`, `agy_acp_server_1.1.1`); compare; D6 floor and warning; `antigravitySessionMeta` with `eagerMcpServers`                                                                                                                                                                                                                                                                                                                              | 1.5.0 steering export; legacy 1.3 family (`:63-72`); `systemPrompt.append`; other gates                                                                      |
| `provider/acp/AntigravityAcpSupport.env.ts`                                                                                      | `antigravityAuthSupport.ts:63-84`, `:203-245`, `:248-272`, `:763-790`                                                                                                                                                                | Profile path; spawn input (`command: binaryPath \|\| "agy"`, `args: ["acp","--gemini-dir",profile,"--app-data-dir","antigravity-acp"]`); environment builder that drops the listed keys case-insensitively and sets `GEMINI_HOME`, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, Linux `SSL_CERT_FILE`; the fake `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0` (G4: it turns a signed-out `authenticate` hang into an immediate `-32603`); file token storage only under D3(b) | API-key and GCP branches; `BROWSER` Node helper (see Risks)                                                                                                  |
| `provider/acp/AntigravityAcpSupport.profile.ts`                                                                                  | `antigravityAuthSupport.ts:718-742`                                                                                                                                                                                                  | Create the profile and `antigravity-acp/` with mode 0700; write `antigravity-acp/settings.json` as `{auth:{type:"oauth-personal"}}` only                                                                                                                                                                                                                                                                                                                        | Links to user config; skills.json; GCP project                                                                                                               |
| `provider/acp/AntigravityAcpSupport.ts`                                                                                          | `acp/AntigravityAcpSupport.ts:141-218`; `antigravityAuthSupport.ts:168-178`                                                                                                                                                          | `makeAntigravityAcpRuntime`: clientInfo `{name:"bigbud"}`, `authMethodId:"oauth-personal"`, `fs:{readTextFile:false, writeTextFile:false}`, `terminal:false`, `sessionMeta`, `resumeMethod:"resume"`, strict resume policy; `isAntigravitySignInRequiredError` (`-32000` "Authentication required", and `-32603` whose message starts "No browser is available here"; both confirmed in G4); `clientCapabilities.elicitation: {form: {}}` (G6)                  | Profile MCP wait (`:737-779`); remaining `:608-779`                                                                                                          |
| `provider/acp/AntigravityAcpSupport.model.ts`                                                                                    | `acp/AntigravityConfig.ts:47-61`; `acp/AntigravityAcpSupport.ts:311-372`                                                                                                                                                             | Model and thinking selection; an unlisted model fails before the prompt (`:360-367`); `default` sentinel sends nothing and reports `currentValue`                                                                                                                                                                                                                                                                                                               | Manifest default; 1.3 family                                                                                                                                 |
| `provider/acp/AntigravityProtocol.permissions.ts`                                                                                | `acp/AntigravityProtocol.ts:88-200`, `:450-486`, `:1077-1121`                                                                                                                                                                        | Approval presentation with the full command, approval options with `allow_always` hidden; the `ask_question` elicitation form (`:202-447`: `qN` single or multi choice with 1-based string indices, `qN_other` text, reply `{action:"accept", content}` or `{action:"cancel"}`), because G6 showed 1.6.1 asks questions through `elicitation/create`; `isAntigravityUserInputRequest` (`interaction_`) kept only as a defensive check                           | Nothing further                                                                                                                                              |
| `provider/acp/AntigravityProtocol.toolCalls.ts`                                                                                  | `acp/AntigravityProtocol.ts:500-600`, `:684-750`, `:804-875`, `:1016-1227`; `acp/AntigravityAcpSupport.ts:240-275`                                                                                                                   | Command, cwd and exit normalisation, with non-zero exit marked failed; `call_mcp_tool` and `mcp_<server>_<tool>` display identity; `toolSummary` stripped from bigbud tool arguments; payload bounding (8,000 characters of text, bounded raw input and output)                                                                                                                                                                                                 | Subagent, swarm and edit-patch parts                                                                                                                         |
| `provider/acp/AntigravityProtocol.plans.ts`                                                                                      | `acp/AntigravityProtocol.ts:915-971` (`:877-912` is child-subagent parsing, left behind)                                                                                                                                             | `update_steps` tool calls turned into ACP plan updates, with their tool rows dropped                                                                                                                                                                                                                                                                                                                                                                            | None                                                                                                                                                         |
| `provider/acp/AntigravitySessionFiles.ts`                                                                                        | `acp/AntigravitySessionFiles.ts:153-200`; `acp/AntigravityProfilePaths.ts`                                                                                                                                                           | Workspace-ownership check, and deleting a probe session's files (`conversations/<id>.db` plus `-wal`, `-shm`, `-journal`, `.meta`, `brain/<id>`, `annotations/<id>.pbtxt`) only for a session id the probe itself created in its own unique temporary directory (G9: 1.6.1 writes no `.meta` for a probe, so upstream's `.meta` ownership check has nothing to read); no-symlink proof                                                                          | Temporary-directory sweeps of legacy paths                                                                                                                   |
| `provider/acp/acpPermissionPolicy.ts` (shared, Phase 2a)                                                                         | `provider-acp/clientPolicy.ts:23-317`                                                                                                                                                                                                | Changed-path extraction (`:117-183`); workspace containment; disposition (allow, ask, deny) for bigbud's three runtime modes, taking the whole permission request                                                                                                                                                                                                                                                                                               | Antigravity-specific and upstream-only branches                                                                                                              |
| `provider/Layers/Antigravity/Provider*.ts`                                                                                       | `AntigravityProvider.ts:61-62`, `:88-185`, `:343-360`, `:506-511`; `Drivers/AntigravityDriver.ts:822-865`, `:945-1108`                                                                                                               | Passive probe (no session); build models from session options (flatten groups, label duplicates, per-model levels, live sessions never overwrite a model's default level); probe in a temporary directory with cleanup                                                                                                                                                                                                                                          | Auto gating; usage; skills; slash commands; account email; maintenance; managed-provider driver                                                              |
| `provider/Layers/Antigravity/Adapter*.ts`                                                                                        | `orchestration-v2/Adapters/AntigravityAdapter.ts:164-532` (ideas only); upstream `adapter.ts:1916-1941`, `:11082-11140`                                                                                                              | Plan mode save and restore; allow-once preference; Stop then bounded process stop (`restartRuntimeAfterInterrupt`); no resume in another checkout (reactor already drops the cursor)                                                                                                                                                                                                                                                                            | Post-settle continuation holds; prompt inactivity timeout; steer ordering; disk-full diagnosis                                                               |
| `provider/acp/fixtures/antigravity-initialize.json` and `provider/acp/AcpClient.antigravity.test.ts`                             | Upstream `packages/effect-acp/test/fixtures/antigravity-initialize.json` with `client.test.ts:632-677`. bigbud's `packages/effect-acp` has no tests or Vitest, so the test follows `provider/acp/AcpClient.stringRequestIds.test.ts` | Decode initialize, `authenticate`, then `session/new` with `mcpServers` and `_meta`                                                                                                                                                                                                                                                                                                                                                                             | None                                                                                                                                                         |
| `provider/Layers/DiscoveryRegistry.descriptors.antigravity.ts` and `provider/acp/AntigravityAcpSupport.profile.ts` (skills part) | `Drivers/AntigravitySkills.ts:28-36`, `:329-332`, `:506-515`                                                                                                                                                                         | The four skill roots (D7, after G12); the profile `config/skills.json` (`{"entries":[{"path":…}]}`, G12) that points at the user's two global skill roots                                                                                                                                                                                                                                                                                                       | Plugin manifests (`:531-600`); bundled skills (`:609-612`); scan budget and frontmatter reader (bigbud's registry already parses skills); `~` expansion gate |

**Left behind entirely:**

- `AntigravityInstallation.ts`, `antigravityCliRelease.ts`, `antigravityCallback.ts`, `AntigravityAuth.ts`
- the three usage files
- `AntigravityChildWork.ts`, `AntigravityPromptFailure.ts`, `AntigravityTurnOutcome.ts` (subject to G13), and the plugin and bundled-skill parts of `AntigravitySkills.ts`
- `AntigravityClientFiles.ts`, `AntigravityEditLocation.ts`, `AntigravityTextGeneration.ts`
- maintenance and update plumbing in the driver.

## Phases

### Phase 0: Live qualification in a private profile (decision gate)

**Goal.** Replace each assumption with recorded evidence and choose D3(a) or D3(b). The only project change is the qualification script.

**Two parts.**

- **Phase 0a (free, can start now):** steps 1–6, 10 and 12–14. No prompt is sent, so nothing is billed. It settles G1–G5, G9, G11 and G12, which is everything Phase 2b depends on except G8.
- **Phase 0b (billable):** steps 7–9 and 15. Steps 7 and 8 each need one short billable prompt, and step 15 may need one more. Get the user's explicit go-ahead before sending any. It settles G6–G8, G10 and G13.

**Preconditions.**

- The Antigravity CLI is installed (done: 1.6.1) and the user has signed in with `agy login`.

**The qualification script is kept.** It lives in the repository as `apps/server/scripts/antigravityQualification/` (split by concern, each file 400 lines or fewer), not as a throwaway under `/tmp`. Upstream has changed this provider 283 times since September 2026 and the CLI releases often, so re-qualifying a new CLI version must be one command. The script works only in its own profile under a temporary directory, takes a flag that allows the billable steps, and writes its evidence as JSON for the validation document. Record the command in `docs/COMMANDS.md` and the root `justfile` once it works.

**Rules.** Never read, copy or print token or credential files, in the user's profile or in the bigbud test profile. Sign-in success is judged only from ACP responses and agy's exit codes.

**Steps.**

1. Record `which agy`, the exact `agy --version` output (stream and exit code) and `agy acp --help`. Confirm that it is the CLI, not the IDE launcher (A11).
2. Write the qualification script (see above). Its working files go under `/tmp/agy-qual/`. It spawns `agy acp --gemini-dir /tmp/agy-qual/profile --app-data-dir antigravity-acp` with `GEMINI_HOME` set and the D2 environment (inherited Google keys dropped), in an empty temporary working directory.
3. **D3(a) test.** Without file token storage, send `initialize`, `authenticate {methodId:"oauth-personal"}`, then `session/new`.
   - Record whether authentication succeeds silently with the user's existing sign-in.
   - Record whether a browser opens or the request hangs. Use a 30 second bound and no `BROWSER` override.
   - Record the error shape if it fails.
4. **Signed-out test.** In a fresh second profile with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (so no sign-in is shared), send `initialize`, `authenticate` and `session/new`.
   - Record the error (expected `-32000`, or `-32603` "No browser is available here").
   - Record whether a browser window opens or the request hangs past a 30 second bound.
   - Repeat once with a fake `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0`, which upstream sets for headless sign-in (`antigravityAuthSupport.ts:229-235`).

   Upstream notes that agy ignores a `BROWSER` helper during `authenticate` (`AntigravityDriver.ts:866-867`), so do not rely on one.

5. **D3(b) test**, only if step 3 fails. Reuse step 4's signed-out profile, with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. The user runs the `--login` command in a terminal; record whether agy refuses it ("terminal session active"). Then repeat step 3's requests against that profile.
6. From the responses, record:
   - protocol version, `agentInfo`, `agentCapabilities` and `authMethods`;
   - session modes;
   - each config option's id, category, values and current value;
   - whether `set_config_option("mode","plan")` and then `"default"` succeed (A6);
   - whether `set_config_option("model", …)` returns that model's `thought_level` values.
7. With the user's go-ahead, run one prompt in that session, with a harmless stdio MCP server in `mcpServers` and in `_meta.antigravity.eagerMcpServers`. The prompt asks the agent to write a file in the temporary directory, call the test tool, and ask the user a question first. Record:
   - every `session/request_permission` payload, including the option ids and kinds, and the `toolCallId` prefix of a question;
   - the `session/update` kinds, and whether `update_steps` appears;
   - the tool naming;
   - the stop reason.
8. Stop the process. Start a new one on the same profile, then:
   - call `session/resume` with the saved id;
   - with the user's go-ahead, send a follow-up prompt and record whether it has the earlier context and whether history was replayed;
   - resume an unknown id and record the error code;
   - kill the process during a running prompt, start a new one and resume. Record whether agy continues the interrupted turn by itself, and whether the client's MCP tools are attached to that continued turn.
9. Send `session/cancel` during a running prompt and during a pending permission request. Record whether the prompt settles and how long it takes. Also start a background command, let the prompt end, and record any `session/update` or `session/request_permission` that arrives with no prompt open.
10. **Isolation and cleanup.**

- List what agy wrote under the test profile (names only).
- Run the session-file deletion from the port map on a probe session and confirm nothing is left behind.
- Compare the user's own `agy conversations list` before and after (a read-only command). It must not change.
- List any directories agy created in the working directory.

11. Save the evidence to `docs/validation/antigravity-acp-qualification-<date>.md`, with account details redacted and the CLI version, OS and architecture included. Delete `/tmp/agy-qual/` afterwards.
12. **Process model (0a).** Open two sessions with different working directories on one `agy acp` process, then repeat with `--process-per-session`. Record whether both sessions work, whether updates and permission requests stay with their own session, and what happens to the other session when one is cancelled or its worker is killed.
13. **Cost (0a).** Record, for a first launch and a repeat launch: time from spawn to the `initialize` response and to the `session/new` response; resident memory of the process tree when idle; where the roughly 1 GB unpack is written and whether it is shared between profiles or repeated per profile.
14. **Skills (0a).** Put one test skill in the working directory's `.gemini/skills`, and point `<profile>/config/skills.json` at a temporary folder holding a second test skill (never at the user's real `~/.gemini`). Record whether each one is listed in the session's available commands or skills, and the exact `skills.json` shape agy accepts. Also record whether agy still creates the empty `.gemini/skills` and `.agents/skills` directories, and whether anything else is written into the working directory.
15. **Failure shape (0b).** If a non-quota API failure can be provoked cheaply and safely (for example by selecting a model the account cannot use), record every `session/update` and the stop reason, and whether anything in the payloads marks it as a failure. Do not use up the user's quota to provoke one. If none can be provoked, record that.

**Gates.**

| Gate | Pass condition                                                                                              | If it fails                                                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1   | `initialize` decodes with bigbud's client; the binary is the CLI                                            | Stop. Report the incompatibility. Do not patch `effect-acp` under this plan                                                                                                                                                                       |
| G2   | All agy state is written under the test profile; the user's `~/.gemini` and conversation list are unchanged | Stop. The private-profile design does not hold on this CLI                                                                                                                                                                                        |
| G3   | D3(a) authenticates silently, or D3(b) completes from a terminal                                            | If neither works, stop and ask the user whether to port upstream's in-app sign-in (a larger scope)                                                                                                                                                |
| G4   | Signed out gives a distinguishable error and never opens a browser or hangs past the bound                  | Fail `authenticate` after a timeout and kill the process. Use the fake `SSH_CONNECTION` if step 4 shows it prevents the browser. Never run discovery automatically while the last known state is signed out; only a manual refresh retries        |
| G5   | `model`, `thought_level` and `mode` behave as A6                                                            | Change the mapping to the recorded shape. If mode is not a config option, add a `session/set_mode` path to the shared runtime in Phase 2b                                                                                                         |
| G6   | Option kinds and the `interaction_` question shape match A7                                                 | Map to the recorded shape. If questions use ACP elicitation instead, port `ask_question` handling (`AntigravityProtocol.ts:202-447`)                                                                                                              |
| G7   | Eager MCP exposes the tool, and a call succeeds                                                             | Rely on lazy `call_mcp_tool` and document the extra approval in `approval-required`. If no MCP tool call works at all, ship without orchestration tools only with the user's agreement                                                            |
| G8   | `session/resume` restores context; an unknown id returns `-32002`                                           | Declare `sessionRecovery: "fresh-restart"`, store no cursor, and raise the access-mode context loss (D5) with the user before Phase 3                                                                                                             |
| G9   | Probe session files are removed completely, and only for the temporary directory                            | Keep probe files and document the space they use; run discovery only on enable and on manual refresh                                                                                                                                              |
| G10  | Cancel settles the prompt and any pending requests within a bound                                           | Stop goes straight to stopping the process after the bound                                                                                                                                                                                        |
| G11  | Several sessions run correctly on one process, and stay isolated from each other                            | Keep one process per session, as planned. If it passes, stop and raise it with the user before Phase 3: a shared process would remove most of the launch cost and the relaunch on access-mode change, but changes the adapter's process ownership |
| G12  | The project test skill and the profile-referenced test skill are both available to the agent                | If only project skills load, v1 discovers and supports project skills only (D7), and the UI and docs say so. If neither loads, raise it with the user before Phase 3                                                                              |
| G13  | A non-quota API failure is recognisable from ACP payloads alone                                             | Record it as a named v1 exception that the user signs off before Phase 3 (Open Questions), or agree to port upstream's log reader. If it passes, Phase 3 maps it to a failed turn                                                                 |

**Results (21 December 2026).** Recorded in [the qualification record](../validation/antigravity-acp-qualification-2026-12-21.md). G1, G2, G3, G5, G8, G9 and G11 (idle) pass; G4, G6, G7, G10 and G12 are partial; G13 was not tested. D3 is (a). Tested-up-to version: 1.6.1. Five billable prompts were used.

**Measurements, not gates.** Step 13's numbers decide two deferred items before Phase 3: whether an idle-process stop is needed in v1, and whether the live access-mode switch (Open Questions) is worth its cost. Record the numbers and the decision in the validation document.

**Exit criteria.** The validation document exists, every gate has a recorded result, D3 is settled, the tested-up-to version (D6) is recorded, and the assumptions table here is updated. Only then does this plan's status change to "In progress". Phase 0a's gates may be recorded first, which unblocks Phase 2b once G8 is also settled or its two outcomes are both covered by Phase 2b's opt-in options.

### Phase 1: Contracts and shared identity

**Depends on:** G5 for the final option shape. Phase 1 cannot be committed alone as written because it leaves exhaustiveness errors, and `AGENTS.md` requires a passing typecheck before each commit. By default, commit Phases 1, 3 and 4 together.

**Try a smaller first commit.** Together the three phases are about 30 new files, which is heavy to review. Before starting, check whether this split typechecks and is safe:

- **Commit A:** the provider id and contracts (this phase), every exhaustive server and web table row filled with its final "unsupported" or declared value, and the web maps — but no provider registration, so Antigravity is not offered anywhere.
- **Commit B:** the adapter, provider, composition and the UI that turns it on.

Use the split only if, with Commit A alone, Antigravity cannot be selected in any picker, settings page or orchestration tool, and a negative test proves it. Otherwise keep the single commit.

**Steps.**

1. `packages/contracts/src/constants/provider.constant.ts`: add `"antigravity"` and the display name `"Antigravity"`. Update `provider.constant.test.ts`.
2. `packages/contracts/src/core/model.ts`: add `AntigravityModelOptions = { reasoning?: TrimmedNonEmptyString }` and the `antigravity` key in `ProviderModelOptions`.
3. `packages/contracts/src/orchestration/orchestration.provider.ts`: add `AntigravityModelSelection` to the `ModelSelection` union.
4. `packages/contracts/src/constants/model.constant.ts`: add `antigravity` to the three maps, using Devin's `"default"` sentinel. The sentinel is never sent as a native id.
5. New file `packages/contracts/src/core/settings.antigravity.ts`, modelled on `settings.muse.ts`:
   - `enabled`, default `false`;
   - `binaryPath`, default `"agy"`.

   No custom models. Register it in `ServerSettings.providers` in `settings.ts`.

6. `packages/contracts/src/core/settings.serverPatch.ts`: add the options patch, the `ModelSelectionPatch` member and the providers patch entry, following Muse.
7. `packages/contracts/src/server/providerProvisioning.ts`: add `"antigravity"` to `ProvisionableProviderKind`.
8. Shared model helpers:
   - `packages/shared/src/model/model.effortFields.ts`: add `antigravity` cases.
   - `model.normalize.ts`: add `normalizeAntigravityModelOptionsWithCapabilities` beside the Devin one, and export it from `model.ts`.
   - Replace the repeated `provider === "cursor" || provider === "devin"` checks with one exported predicate (for example `usesAcpReasoningOption`) that includes `antigravity`.
9. `packages/contracts/src/server/externalUsage.ts`: add `"antigravity"` to `DesktopExternalUsageProvider`, as was done for `devin` and `cliProxy`.
10. `packages/shared/src/providerAttachments.ts`: no edit if G1 shows image support. Otherwise add a scoped exclusion with a reason and a negative test.
11. Check that the `packages/contracts/package.json` subpath exports cover the new settings file.
12. No separate discovery label is needed: `SERVER_DISCOVERY_PROVIDER_LABELS` (`packages/contracts/src/constants/provider.constant.ts:64`) is built from the provider ids, so adding the id in step 1 lets discovered skills carry the `antigravity` label (D7). Verify this still holds.
13. `packages/contracts/src/constants/terminal.constant.ts`: remove `"antigravity"` from `TERMINAL_ONLY_AGENT_KINDS`. Once it is a provider id it must not also be a terminal-only kind. The id is the same string, so nothing stored needs migrating.

**Tests.**

- Decoding sparse and old settings: Antigravity absent, and disabled by default.
- Model selection round trip.
- Patch decoding.
- The effort-field helpers.

**Exit criteria.**

- Contracts and shared typecheck.
- Each remaining exhaustiveness error elsewhere is listed in a change manifest that Phases 3 and 4 work through.

### Phase 2: Shared ACP pieces (no behaviour change)

**Goal.** Give the Antigravity adapter shared building blocks instead of a third copy of Devin's helpers, and add the opt-in runtime features upstream relies on. Defaults stay as they are, so Cursor and Devin are unchanged. The phase has two parts:

- **2a** does not depend on agy's behaviour and can start now.
- **2b** changes the shared runtime in ways Phase 0 may reshape (G4, G5, G8), so it waits for Phase 0.

#### Phase 2a: helpers and permission policy (can start now)

**Steps.**

1. **Move Devin's provider-neutral helpers.** Move them from `provider/Layers/Devin/Adapter.helpers.ts` into focused modules under `provider/acp/`. Devin re-imports them and its exported names stay the same:
   - mode alias search and `isPlanMode`;
   - `selectAutoApprovedPermissionOption`;
   - pending-request settlement, with the `PendingApproval` and `PendingUserInput` types.
2. **Move the generic config-option helpers** (model-option lookup, models from config options) from `Layers/Devin/Provider.config.ts` into `provider/acp/`. Devin delegates to them.
3. **Reply selection by option kind.** Add `selectAcpPermissionOptionId(request, decision)` beside `acpPermissionOutcome`. It picks the `optionId` from the request's options by `kind` (`allow_once`, `allow_always`, `reject_once`) and returns an explicit result when no option of that kind exists. Devin and Cursor keep calling `acpPermissionOutcome`.
4. **Allow-once preference.** Give `selectAutoApprovedPermissionOption` an optional preference argument, so a caller can ask for `allow_once` only. The default stays as it is today.
5. **Shared permission policy.** New file `provider/acp/acpPermissionPolicy.ts`, a port of the provider-neutral subset of upstream `clientPolicy.ts:23-317`:
   - extract changed paths from a permission request's tool call (`:117-183`);
   - check workspace containment, including extra roots;
   - `acpPermissionDisposition(runtimeMode, request, roots)`, returning `allow`, `ask` or `deny` per D4 for bigbud's three runtime modes. It takes the whole request, so a request whose `subject` is a command counts as execute (`clientPolicy.ts:304-311`).

   No current adapter uses it yet.

6. Leave the Cursor adapter untouched.

**Tests.**

- Existing `Layers/Devin/*.test.ts` and `provider/acp/*.test.ts` pass unchanged.
- New unit tests:
  - the moved helpers;
  - the reply selector with standard ids, `allow`/`deny` ids, and a missing kind;
  - the auto-approve preference;
  - the policy table:
    - all three runtime modes;
    - an edit inside the workspace, an edit outside it, and an edit with one path outside;
    - a read, an execute, a command `subject` on a non-execute tool call, and a tool call with no paths.

**Exit criteria.**

- No Devin or Cursor behaviour or test expectation changes.
- Every touched file is 400 lines or fewer.
- Phase 2a can be committed on its own.

#### Phase 2b: opt-in runtime options (after Phase 0)

**Steps.** Each option defaults to today's behaviour.

1. **Spawn environment.** Add `envMode?: "merge" | "replace"` to `AcpSpawnInput`, default `"merge"`. With `"replace"`, `AcpSessionRuntime.ts:165` passes `env` as is. On Windows, check that `shell: true` still quotes a `--gemini-dir` path that contains spaces.
2. **Session `_meta`.** Add `sessionMeta?: (initializeResult) => Record<string, unknown> | undefined` to `AcpSessionRuntimeOptions`. When it is set, include `_meta` on `session/new`, `session/load` and `session/resume` (upstream `provider-acp/AcpSessionRuntime.ts:2405-2427`).
3. **Resume method.** Add `resumeMethod?: "load" | "resume"`, default `"load"`. `"resume"` calls the client's existing `resumeSession`.
4. **Resume failure policy.** Add `resumeFailurePolicy?: "create-new" | "fail"`, default `"create-new"`. With `"fail"`, a failed resume or load returns the ACP error instead of silently creating a new session.
5. **Authenticate timeout.** Add `authenticateTimeout?: Duration`. When it expires, the runtime fails with a typed error and the process is stopped.
6. ~~**Only if G5 requires it:** a `session/set_mode` path for `setMode`.~~ Not needed: G5 showed `set_config_option("mode", …)` works on 1.6.1.
7. **Form elicitation (G6).** Add `clientCapabilities?: { elicitation?: { form: {} } }` to `AcpSessionRuntimeOptions`, passed through on `initialize`, default absent. Add `extRequestHandlers?: Record<string, handler>` so an adapter can answer `elicitation/create` through the client's existing `handleExtRequest` (`packages/effect-acp/src/client.ts:137-140`); bigbud's generated schema only knows `session/elicitation`, and unknown methods already route to the ext handler (`protocol.routing.ts:213-217`). No `effect-acp` change.

**Tests**, using `acp/AcpSessionRuntime.test.helpers.ts`:

- both environment modes, including an inherited `GEMINI_HOME` being dropped under `"replace"`;
- `_meta` present on new, load and resume only when configured;
- both resume methods and both failure policies;
- the authenticate timeout;
- the elicitation capability present only when configured, and an `elicitation/create` request reaching the registered ext handler.

**Exit criteria.** Same as 2a. Phase 2b can be committed on its own, before or together with Phases 1, 3 and 4.

### Phase 3: Server provider, adapter and composition

**Depends on:** the Phase 0 gates and Phases 1, 2a and 2b.

**New files.** Each is 400 lines or fewer; see the port map for sources.

- `provider/Services/Antigravity/Adapter.ts` and `Provider.ts`: service tags.
- `provider/acp/AntigravityAcpSupport.ts`, `.version.ts`, `.env.ts`, `.profile.ts`, `.model.ts`.
- `provider/acp/AntigravityProtocol.permissions.ts`, `.toolCalls.ts`, `.plans.ts`.
- `provider/acp/AntigravitySessionFiles.ts`.
- `provider/Layers/Antigravity/Provider.ts`, `Provider.probe.ts`, `Provider.discovery.ts`, `Provider.models.ts`.
- `provider/Layers/Antigravity/Adapter.ts`, `Adapter.helpers.ts`, `Adapter.startSession.ts`, `Adapter.startSession.events.ts`, `Adapter.permissions.ts`, `Adapter.sendTurn.ts`.
- `provider/Layers/Antigravity/Composition.ts`, modelled on `Muse/Composition.ts`.
- `provider-provisioning/recipes/antigravity.ts`, registered in `recipes/index.ts`. The user provisions `agy`. The sign-in step shown is the D3 outcome. The install commands come from the official install page.

**Provider snapshot behaviour.**

1. **Disabled:** report "disabled in bigbud settings" immediately and spawn nothing.
2. **Probe**, each step with the existing 8 second bound:
   - Run `agy --version`.
   - If it parses, run `agy acp --help`.
   - Report separately: "not installed or not on PATH"; "installed, but this `agy` is not the Antigravity CLI"; timeout; non-zero exit.
3. **Version:** below 1.5.26 is an error with an upgrade message and no discovery. From 1.5.26 up to (not including) 1.5.30 is a warning.
4. **Account state** is "unknown" until a session proves otherwise. Message: "Antigravity is installed. Google sign-in is checked when a session starts." This follows upstream (`AntigravityProvider.ts:61-62`).
   - A sign-in-required error from discovery or a session sets `unauthenticated`, with the D3 instruction.
   - Never inspect the keyring or the profile's token files.
5. **Model discovery** runs only when the provider is enabled, on manual refresh, and at server start, never hourly:
   - Prepare the profile, then start a runtime in a fresh temporary directory under the profile, with `mcpServers: []`.
   - Run `authenticate` and `session/new`.
   - Read the model options, then call `setModel` on each model to collect its `thought_level` values from the `set_config_option` responses. Restore the original model.
   - Stop the runtime and delete that session's files (port map, `AntigravitySessionFiles.ts`).
   - Bound the whole discovery at 90 seconds, as upstream's `refreshModels` does (`AntigravityDriver.ts:1274-1330`). Devin's 15 second bound (`Layers/Devin/Provider.shared.ts:14`) is too short for one `setModel` per model. A failure is a warning that keeps the last good catalog.
   - Build models per upstream `AntigravityProvider.ts:88-185`: groups flattened, duplicate names labelled, each model offering only the levels it reported, and the default model aliased.
6. **Live updates:** model and thinking options seen in live sessions update the catalog but never overwrite a model's default level (upstream `:102-115`).
7. **Wrapping:** wrap in `makeManagedServerProvider` with the effort cache decorator.
   - The periodic refresh reruns only the cheap probe.
   - Set `supportedRuntimeModes` explicitly.
   - Leave `continuation` at its default of `true` (`providerSnapshot.ts:219`), which matches the transcript-replay continuity in D5.

**Adapter behaviour.**

1. **`startSession`:**
   - Validate the provider and a non-empty `cwd`.
   - Refuse any non-local runtime or workspace target with `ProviderAdapterValidationError` before spawning anything.
   - Resolve targets with `resolveProviderExecutionContext` and set both execution target ids, as `Devin/Adapter.startSession.ts:260-263` does.
   - Prepare the orchestration bridge and pass its `mcpServers`.
   - Start the runtime with:
     - D2 spawn input and `envMode: "replace"`;
     - `authMethodId: "oauth-personal"` and an authenticate timeout;
     - `sessionMeta` setting `eagerMcpServers: ["bigbud_orchestration"]`;
     - `resumeMethod: "resume"`;
     - `resumeFailurePolicy: "fail"` when a cursor is present.
   - Store `resumeCursor{schemaVersion, sessionId}`.
   - Under a cursor start, stop any process the adapter still owns for the thread before resuming (`Layers/Devin/Adapter.startSession.ts:85-87`).
   - G8: after a SIGKILL mid-prompt, agy 1.6.1 did **not** continue the interrupted turn by itself after resume, and the MCP servers passed with `session/resume` were reconnected. Keep only a cheap guard: if turn updates arrive after resume and before the first bigbud prompt, send `session/cancel` (upstream `AntigravityAdapter.ts:400-402`).
   - Set the fake `SSH_CONNECTION` in the spawn environment and bound `authenticate` (G4).
2. **Failure classes:**
   - A resume error (`-32603` "Failed to read session …" for an unknown or deleted id on 1.6.1, `-32002` "Session not found", or any other) is returned with `failureClass: "session-dead"` set explicitly. At turn start the reactor then runs its single fresh-replay step with a recovery activity. On the access-mode path the mode change fails and the next send replays the transcript (D5).
   - A sign-in-required error (`-32000` "Authentication required", or `-32603` starting "No browser is available here") is returned with `failureClass: "auth-or-quota"` and the D3 instruction, so no revive or replay runs against a signed-out CLI.
   - `stopReason: "refusal"` ends the turn as failed with a quota message and `auth-or-quota`.
   - Leave `sessionRecovery` undeclared, as Devin does, unless G8 failed.
3. **Access modes (D4):**
   - Select native `plan` for the plan interaction mode, saving the previous native mode and restoring it afterwards (Devin's `isPlanMode` search).
   - Otherwise select native `default`.
   - Use the mode ids recorded in G5: `default` and `plan`, set through `set_config_option` with config id `mode`. 1.6.1 also accepts `accept-edits` and `auto`; bigbud still never selects them.
   - Never select `auto` or `accept-edits`.
4. **Permission requests**, handled in this order in `Adapter.permissions.ts`:
   1. **Questions (G6).** Advertise `elicitation: {form: {}}` and register an `elicitation/create` handler (Phase 2b step 7). Turn the `ask_question` form into a user-input request and reply `{action:"accept", content:{qN:"<1-based index>"}}`, or `{action:"cancel"}` when dismissed. A `session/request_permission` whose `toolCallId` starts with `interaction_` is handled the same way, defensively. Never answered automatically, in any mode. Without the capability agy prints the question as text, which bigbud must not rely on.
   2. Otherwise compute `acpPermissionDisposition` from the thread's current runtime mode:
      - `allow`: reply with the allow-once option, chosen by kind;
      - `deny`: reply with the reject option;
      - `ask`: open bigbud's approval request using `parsePermissionRequest`, `makeAcpRequestOpenedEvent` and `makeAcpRequestResolvedEvent`, with upstream's approval presentation.
   3. User decisions map as follows: `accept` to allow-once; `acceptForSession` also to allow-once, because agy offers no `allow_always` (bigbud does not remember it for later requests in v1); `decline` to reject; cancel to `cancelled`.
   4. Never send `allow_always`.
5. **Tool calls and plans:**
   - Apply `AntigravityProtocol.toolCalls.ts` normalisation before mapping to canonical events.
   - Turn `update_steps` calls into plan updates and drop their tool rows.
   - Updates that arrive with no active turn are logged at debug level and counted; they are never sent into a finished turn.
   - A permission request or question that arrives with no active turn (for example after a background command finishes, upstream `AntigravityAdapter.ts:403-406`) is answered with the `cancelled` outcome and logged. It is never approved. Background work after a turn ends is a documented v1 limitation.
6. **Model and thinking level:**
   - The catalog is authoritative. Do not copy Devin's silent fallback (`DevinAcpSupport.ts:85-111`).
   - A requested model that is neither the sentinel nor in the live list fails before the prompt with a "not submitted" validation error.
   - The sentinel sets nothing, and the session and `turn.started` report the agent's real current model.
   - Set the thinking level through `thought_level` using the shared effort helpers, including `ExactDelegatedAcpEffort` and `applyExactDelegatedAcpEffort` (`provider/acp/acpSessionEffort.ts:100-105`) for delegated threads, as `DevinAcpSupport.ts:17` does. Re-read the levels after each model switch, and re-apply model and level after a resume (#1460).
7. **`sendTurn`:**
   - Follow `Devin/Adapter.sendTurn.ts`: refuse while an interaction or a turn is pending (no steering), check that the agent process is alive, and send text and image parts.
   - Emit `turn.started`, then exactly one of `turn.completed`, `turn.aborted` or a failure.
8. **`interruptTurn`:**
   - Settle pending approvals and questions as cancelled, then send `session/cancel`.
   - If the prompt has not settled within 10 seconds, stop the process. G10: with a permission pending, agy settled the prompt as `cancelled` in 4 ms without a reply; cancel while streaming was not measured. The next message then takes the normal fresh-replay path. This follows upstream's `restartRuntimeAfterInterrupt`.
   - `stopSession` and `stopAll` reuse `makeAcpSessionStop` and `stopAcpSessions`.
9. **Declared capabilities:**
   - `sessionModelSwitch: "in-session"`;
   - no steer, rewind or fork;
   - `inspectActiveTurn` unavailable;
   - subagents per the table below.
10. **Native event logging:** none in v1, because the optional seam has no logger. Record this as an observability gap.

**Composition and tables.**

1. `OptionalProviderComposition.ts`: add `appendAntigravityRegistration`, with the same duplicate guard as Muse. Keep the entries for cliProxy, OpenCode V2 and Muse intact.
2. Registration capabilities:
   - `supportsRemoteProviderRuntime: false` and `supportsLocalRuntimeRemoteWorkspace: false`;
   - `toolInjectionMode: "mcp"` and `needsBuiltinsDisabled: false`;
   - `compactionBehavior: "unknown"` and `tokenUsageSemantics: "unavailable"`;
   - `sessionHistorySemantics: "persistent"`.
3. Exhaustive tables:
   - `providerWorkloadSupport.ts`: `interactive: true`, all others false.
   - `providerSessionModelSwitch.ts`: `"in-session"`.
   - `providerSubagents.capabilities.ts`: `gated`, with evidence text citing the Phase 0 document.
   - `providerRemoteWorkspaceConformance.ts`: `backend: "unsupported"`, with the reason.
   - `ThreadOrchestrationTools.modelChoice.effort.ts`: `"runtime"`.
   - `orchestration/Layers/LearningReactor.logic.ts`: add the case.
4. Use the Phase 1 predicate at `ProviderCommandReactorSessionOps.send.ts:126,138` and `ThreadOrchestrationTools.modelChoice.effort.ts:85`.
5. Lists the compiler does not check:
   - `terminal/terminalAgents.ts`: replace the terminal-only descriptor that already exists with `providerAgent("antigravity", { aliases: ["Antigravity CLI"], executables: ["agy"] })`. Update the tests added with it (`Manager.agentDetection.generic.test.ts`, `terminalTaskTitle.test.ts`, and web `terminal.store.agentKind.test.ts`, `SidebarThreadTerminalProviderIcon.test.tsx`) to expect a provider, and drop the entry from web `terminalAgentIcons.ts`.
   - `maintenance/inventory.ts` and `maintenance/external.ts`.
   - `apps/desktop/scripts/connection-smoke.fixture.mjs`.
   - `apps/server/scripts/providerConformance/rows.ts`.
6. Deliberately not edited:
   - `RoutingTextGeneration.ts` and `FULL_TEXT_GENERATION_PROVIDERS`
   - `ThreadCoordinationConfirmation.questionTool.ts`
   - `ssh/sshOwnerClient.codec.shell.ts`
   - `scripts/lib/sleep-wake-probe.sources.ts`
   - `FRESH_REPLAY_EXCLUDED_PROVIDERS`
   - `tsdown.config.ts`
   - usage-limit readers
   - persistence: the generic resume cursor is enough, so no migration.

**Skills (D7).**

1. Add Antigravity's four roots (D7, after G12) to the discovery registry. `DiscoveryRegistry.descriptors.ts` is at 359 lines and four more entries would pass 400, so first split the per-provider lists out by concern (for example `DiscoveryRegistry.descriptors.antigravity.ts`, or one module per provider group), then add the entries.
2. In `AntigravityAcpSupport.profile.ts`, write `<profile>/config/skills.json` as `{"entries":[{"path":"<root>"}]}` (G12), pointing at the user's two global skill roots. Rewrite it on each profile preparation so a changed home directory is picked up. Skip it when G12 showed that only project skills load.
3. Check the web surfaces that show discovered skills (composer skill picker, settings) for per-provider maps that need an `antigravity` entry, and that Antigravity's skills are offered only when Antigravity is the thread's provider, as for other providers.
4. An empty or missing root is "no skills", never an error. This matters because agy creates empty `.gemini/skills` and `.agents/skills` folders itself.

**Things v1 handles rather than only documents.**

1. **Failed access-mode change.** When the resume fails during an access-mode change, the user must not see a bare failure. The message says that the mode was not changed in the running session and that the next message continues from the transcript. While implementing, check whether `processRuntimeModeSet` can instead accept the mode change and let the next send start fresh under the new mode, since that send replays the transcript anyway; take that path if it needs no shared reactor change, otherwise keep the clear message.
2. **Profile growth.** Conversations accumulate in bigbud's profile. When a thread is deleted, remove its native session files using the same ownership-checked deletion as probe sessions (`AntigravitySessionFiles.ts`). Show the profile's location and a "reset profile" instruction in the provider card helper text. A size-based retention policy is deferred.
3. **API failures (G13).** If G13 passed, map the recognised shape to a failed turn with `auth-or-quota` or a provider error as appropriate, with tests from the recorded payloads. If it did not, follow the decision recorded with the user.
4. **Workspace folders.** bigbud does not delete the empty `.gemini/skills` and `.agents/skills` folders agy creates: they are harmless to Git and are valid skill roots. The docs mention them.
5. **Version warning.** Implement D6's tested-up-to warning beside the floor and the 1.5.30 warning.
6. **Platform claim.** Implement D8: on a platform not yet exercised, the provider card states that Antigravity is untested there.

**Tests.** Adapt upstream's behavioural specs, rewritten against bigbud helpers (`Layers/AcpAdapter.startSession.test.helpers.ts`, `acp/AcpSessionRuntime.test.helpers.ts`):

- **Support modules:**
  - the version table, including `agy_acp_server_1.1.1` and the floor and warning boundaries;
  - session `_meta` naming `bigbud_orchestration`;
  - the environment builder: runs with an isolated profile without changing the base environment, and drops inherited Google keys;
  - sign-in-required detection for `-32000` and the `-32603` browser message;
  - model selection: an unlisted model fails, the sentinel reports the real model, the saved model is restored after resume.
- **Protocol:**
  - an `interaction_` request becomes single-choice input, not an approval;
  - the exact opaque option ids are returned;
  - approval presentation shows the full command;
  - command and exit-code normalisation, keeping zero, missing, in-progress and non-execute exit codes from failing;
  - `toolSummary` dropped only from bigbud's own tool calls;
  - bounding;
  - `update_steps` shown as a plan, not as tool rows.
- **Session files:** deletes only sessions recorded for the probe directory, keeps another workspace's session, and refuses symlinks.
- **Provider:**
  - disabled spawns nothing;
  - missing binary, IDE launcher, timeout, too old and warning range;
  - the probe opens no session;
  - discovery success, with per-model levels and cleanup called;
  - a discovery failure keeps the last catalog;
  - sign-in required makes the provider unauthenticated;
  - option groups are flattened without merging distinct model ids.
- **Adapter:**
  - a remote target is refused before spawning;
  - MCP servers and `_meta` are sent on new and on resume;
  - a resume failure surfaces as `session-dead` instead of a new session;
  - the auth error is `auth-or-quota`;
  - `classifyTurnStartFailure` agrees with both;
  - each runtime mode selects native `default`, and plan mode selects `plan`;
  - leaving plan keeps the thread's current permission mode;
  - permission dispositions follow the policy table;
  - `full-access` never auto-answers a question and never sends `allow_always`;
  - a pending interaction is refused;
  - a dead agent is refused;
  - each turn has one terminal event;
  - cancel works while awaiting approval and while awaiting an answer;
  - Stop on a prompt that does not settle recycles the process;
  - `refusal` maps to a quota failure;
  - a permission request or question with no active turn is cancelled, never approved.
- **Reactor integration:**
  - an access-mode change mid-thread restarts with the cursor, through `processRuntimeModeSet`, and continues the native context;
  - a resume failure on that path fails the mode change, puts back the previous session status, and the next send starts fresh with the transcript replayed;
  - a resume failure at turn start runs one fresh replay with a recovery activity;
  - an interrupted turn that agy continues after resume is cancelled before the next bigbud prompt.
- **Skills:**
  - each of the five roots is discovered with the `antigravity` label and the right source (project or user);
  - an empty root and a missing root give no skills and no error;
  - `~/.agents/skills` is not listed for Antigravity;
  - the profile `skills.json` names only the two global skill roots, and is not written when project-only support was chosen.
- **Handled gaps:**
  - a failed resume on access-mode change shows the continuation message;
  - deleting a thread removes only that thread's native session files;
  - the tested-up-to warning appears above the recorded version and not at or below it.
- **Composition:**
  - Antigravity coexists with cliProxy, OpenCode V2 and Muse;
  - duplicate registration throws;
  - adapter lookup works.
- **Conformance:**
  - extend `providerSubagents.conformance.test.ts`, `providerSessionModelSwitch.test.ts`, `providerRemoteWorkspaceConformance.test.ts` and `ProviderAdapterRegistry.test.ts`;
  - text generation with an Antigravity selection returns unsupported.
- **Fixture:** `apps/server/src/provider/acp/fixtures/antigravity-initialize.json` from G1's recorded response (redacted), decoded in `apps/server/src/provider/acp/AcpClient.antigravity.test.ts`, which follows `AcpClient.stringRequestIds.test.ts`. `packages/effect-acp` has no test setup.

**Exit criteria.**

- The server typechecks and the focused tests pass.
- The server starts with Antigravity disabled, and with `agy` missing, without affecting other providers.

### Phase 4: Web, mobile and desktop surfaces

**Depends on:** Phase 1 (types). Can run alongside Phase 3.

**Steps.**

1. `apps/web/src/components/chat/provider/providerDescriptors.tsx`: add the `antigravity` descriptor:
   - the existing `AntigravityIcon`, `pickerAvailable: true`, `supportsSubProviderID: false`, `catalogAuthoritative: true`, `customModels: null`, `traitsEnabled: true`;
   - a binary path setting;
   - a setup link to the official install page;
   - helper text explaining the private profile and the D3 sign-in step.
2. The provider card shows the D3 sign-in instruction when the snapshot is `unauthenticated`. Under D3(b) that is the exact command, with a copy button. It reuses the existing provider-card status and message components; no new sign-in UI.
3. Model selection plumbing:
   - `components/chat/provider/composerProviderRegistry.tsx`;
   - `models/provider/selection-helpers.models.ts`;
   - `stores/composer/normalization.store.models.ts`;
   - `stores/composer/actions.model.store.ts`. It is at the 400-line limit: split it by concern first (for example into `actions.model.store.options.ts`), then add the case.
4. Exhaustive web maps:
   - `components/settings/ProvidersSettingsSection.logic.ts`;
   - `components/ProviderRecoveryToastCoordinator.logic.ts`;
   - `components/usage/UsageExternalData.providers.logic.ts`, with a coverage note: "Antigravity usage is not read by bigbud";
   - `PROVIDER_NAMES` in `components/usage/UsageExternalData.tsx`.
5. Lists the compiler does not check:
   - `components/maintenance/MaintenanceProgramsSection.tsx` and `components/terminal/terminalDisplay.ts`;
   - verify only: `ProviderCard.tsx`, `TraitsPicker.tsx`, `TraitsPicker.logic.ts`, `models/provider/provider.models.ts`.
6. Capability gating comes from the server snapshot, not from new name checks. Confirm Antigravity is absent from the text-generation override in `components/settings/AiSettingsSection.tsx`.
7. Antigravity questions use the existing pending user-input panel; verify single-choice rendering. Plans use the existing plan rendering.
8. Mobile:
   - add the entries the compiler flags in `apps/mobile-web/src/test-fixtures/MobileParityReference*.tsx`;
   - check `logic/mobileModelSelection.logic.ts`;
   - verify `components/threads/MobileThreadProviderIcon.tsx`.
9. Desktop: exclude `"antigravity"` from file sources in `apps/desktop/src/externalUsage.coverage.ts:3-6`, beside `devin` and `cliProxy`.
10. UI conventions:
    - `text-sm` controls and `text-xs` helper text;
    - status colours as in `AGENTS.md`;
    - setup links rendered the way neighbouring descriptors render them.

**Tests.**

- Selection helpers and store normalisation: round trip of model plus reasoning, with unknown persisted values kept.
- The provider settings and model picker tests, extended for the new descriptor.
- Browser tests only for affordances that change: the provider card with the sign-in instruction, and the picker entry.

**Exit criteria.**

- Web and mobile typecheck.
- Antigravity appears in settings, disabled by default.
- Enabling it with `agy` missing shows the install message.
- Signed out shows the D3 instruction.

### Phase 5: Live validation, review and documentation

**Depends on:** Phases 3 and 4, and a working D3 sign-in.

**Steps.**

1. Run the desktop dev stack against the real CLI, covering the Acceptance Criteria. Record the results, CLI version, OS and architecture in the Phase 0 validation document. Confirm again that the user's `agy conversations list` is unchanged.
2. Compare Windows and Linux with macOS:
   - binary resolution: `%LOCALAPPDATA%\agy\bin` on Windows, `~/.local/bin/agy` elsewhere;
   - quoting of profile paths;
   - keyring behaviour under D3(a);
   - process termination.

   Claim only the platforms actually exercised (D8), and record the tested-up-to CLI version (D6).

3. Run the review agent, apply code-consistency fixes, then ask the user before any commit.
4. After the live run passes, update documentation:
   - the provider integration checklist: section 3 id list and a support ledger entry;
   - the provider list in `AGENTS.md`;
   - `docs/CHANGELOG.md`;
   - a new `docs/providers-antigravity.md`, rewritten for bigbud from upstream's `docs/user/providers-antigravity.md`. It covers setup, sign-in, the private profile and where it lives, how to reset it, what does not carry over from the user's own `agy`, which skill folders are discovered and how global skills reach the private profile, the workspace directories agy creates, privacy, the platforms claimed, and the known limitations.

## Risks And Decision Gates

- **Relying on behaviour upstream disabled (D3(a)).**
  - Risk: a later CLI may stop sharing the keyring sign-in across profiles.
  - Mitigation: the sign-in-required path already gives a clear instruction, and D3(b) is the documented fallback. Phase 5 retests on each platform claimed.
- **A signed-out `authenticate` opens a browser or hangs.**
  - Upstream guards against this with a `BROWSER` helper and stdout and stderr transforms.
  - agy ignores a `BROWSER` helper during `authenticate` (upstream `AntigravityDriver.ts:866-867`).
  - Mitigation: the authenticate timeout plus G4. Phase 0 step 4 decides whether the fake `SSH_CONNECTION` is needed, and discovery never runs automatically while the last known state is signed out.
- **Silent loss of native context.**
  - Risk: the shared load-then-create fallback and the access-mode restart path could both lose context without telling the user.
  - Mitigation: strict resume policy, explicit failure classes, a resume cursor (D5), and a reactor-integration test.
- **Questions answered automatically.**
  - Mitigation: question detection runs before any policy decision, with tests in every mode.
- **Orchestration tool approvals.**
  - Risk: if eager MCP fails, `call_mcp_tool` asks in `approval-required`.
  - Mitigation: G7. Accept the prompts and document them. Never write allow rules anywhere.
- **Upstream drift.**
  - Upstream changes this provider often (283 commits since September 2026).
  - Mitigation: record the upstream commit used. Treat later upstream fixes as a separate `@fork-upstream-adapter` task.
- **Late updates and wedged prompts.**
  - agy sends updates after a prompt returns, and can wedge after Stop.
  - Mitigation: updates outside a turn are logged, and Stop has a bounded process stop. Documented as limitations.
- **API failures reported as normal completion.**
  - Risk: without upstream's SQLite log reading, some quota and API errors appear as an assistant message followed by a normal completion.
  - This conflicts with the repository's reliability-first priority, so it is not left as a documentation note. Mitigation: map `refusal`; Phase 0b records what a failure looks like (G13); then either detect it or the user signs off a named exception before Phase 3.
- **Process cost.**
  - Phase 0 measured about 1 s to a ready session and about 200 MB idle per process on 1.6.1 (no 1 GB unpack), with one process per session.
  - Mitigation: discovery runs only on enable, refresh and startup, and the periodic refresh is the cheap probe. Phase 0a measures launch time and memory and tests whether one process can serve several sessions (G11); the idle stop and the live access-mode switch are decided from those numbers, not assumed.
- **Listing skills the agent cannot use.**
  - Risk: bigbud's registry scans the user's real folders, while the agent runs in a private profile.
  - Mitigation: D7 pairs every discovered root with a way for the agent to load it, G12 verifies both, and the fallback is project skills only.
- **Untested newer CLI versions.**
  - Risk: the CLI is already a minor version past the research.
  - Mitigation: the tested-up-to warning (D6) and a qualification script kept in the repository.
- **Profile growth.**
  - Risk: native conversations accumulate in bigbud's state directory.
  - Mitigation: session files are removed with their thread, and the profile can be reset by hand.
- **Profile contents.**
  - Under D3(b), agy writes a token file inside bigbud's state directory.
  - Mitigation: mode 0700. bigbud never reads it. The docs explain where it is and how to reset it.
- **`agy` name collision with the IDE launcher.** Mitigation: the `acp --help` probe.
- **Regressing Devin or Cursor.** Mitigation: Phase 2a is pure moves plus new modules, and Phase 2b adds opt-in options with unchanged defaults, guarded by the existing tests. Cursor is untouched.
- **Terms of service and privacy.**
  - Only the wrap-the-harness route is used: no credential reads, no model proxying, no permission-bypass flags.
  - The docs mention that interactions on consumer accounts may be used by Google.
- **Moving worktree.** Mitigation: rerun the checklist's section 25 searches for `devin` and `muse` before each phase.

**Rollback.** Nothing to migrate: the only additions are the provider id, a settings key, model selections and bigbud's profile directory.

- Disabling the provider stops new sessions.
- A full revert must keep the id decodable, as was done for `opencode`, so historical threads stay readable.
- The profile directory can be deleted by hand.

## Testing And Validation

Run focused checks only. Full-suite or workspace-wide runs need the user's approval first. Never run `bun test`.

- Focused server tests:

  ```sh
  bun run --cwd apps/server vitest run src/provider/Layers/Antigravity src/provider/acp src/provider/Layers/Devin src/provider/Layers/OptionalProviderComposition.antigravity.test.ts
  ```

  Add the conformance and reactor-integration tests named in Phase 3.

- Focused contracts, shared, `effect-acp` and web tests through each package's Vitest script, on the changed test files. Confirm the invocations in `docs/COMMANDS.md`.
- Formatting and lint (`oxfmt`, `oxlint`) on explicit file paths. Guard the file list, because an empty list formats the whole repository.
- The configured package typechecks for contracts, shared, effect-acp, server, web and mobile-web.
- A direct check that every added or materially edited code file is 400 lines or fewer.
- Browser tests where affordances changed: `bun run --cwd apps/web test:browser <file>`.
- The manual live checks from Phase 5.

Report the scope actually run and any failures. Never describe blocked checks as passed.

## Acceptance Criteria

**Setup and status**

- With `agy` installed and the D3 sign-in done, enabling Antigravity shows a ready provider with a live model list and the detected version.
- Missing binary, IDE launcher on PATH, too-old version and signed out each show their own message. Server startup and other providers are unaffected.
- With the CLI signed out, a send fails once with the D3 instruction, and no replay is attempted.

**Conversations**

- Two consecutive turns in one thread share context.
- Two threads running at once stay in separate native sessions.
- Text, thinking, tool calls and Antigravity's checklist (as a plan) render. Each turn ends with one terminal state.
- Selecting a model that is no longer in the live list fails before sending. The recorded model is always the one that ran.
- The agent can call at least one bigbud orchestration tool.

**Access modes and approvals**

- `approval-required` prompts for edits and commands.
- `auto-accept-edits` does not prompt for workspace edits, but does prompt for commands and for edits outside the workspace.
- `full-access` does not prompt for edits or commands.
- Plan mode produces a plan without edits.
- An Antigravity question always reaches the user, in every mode.

**Stop and recovery**

- Stop ends a running turn, a turn waiting on approval, and a turn waiting on an answer. A prompt that does not settle is recycled.
- Changing the access mode mid-thread keeps the conversation's context.
- After stopping the session or restarting the server, the next message starts a new native session with the transcript replayed, as Cursor and Devin do.
- A failed native resume at turn start ends in one fresh replay with a recovery activity. A failed resume during an access-mode change fails that change visibly, and the next message replays the transcript. Neither case continues on a silent empty session.
- A permission request or question that arrives when no turn is running is never approved.

**Isolation and limits**

- The user's own `agy` conversation list, settings and `~/.gemini` are unchanged after discovery and conversations.
- A remote-workspace thread cannot start an Antigravity session, and the UI says why.
- Antigravity is not offered for text generation, shows no usage limits, and has no fork, rewind or steer controls.

**Skills**

- A skill in the project's `.gemini/skills`, `.agents/skills` or `.agent/skills` appears in bigbud's skill list for an Antigravity thread without any setup, and the agent can use it.
- A skill in `~/.gemini/config/skills` or `~/.gemini/antigravity-cli/skills` does the same, unless G12 limited v1 to project skills, in which case the UI and docs say so.
- Nothing under the user's `~/.gemini` is written while discovering or using skills.

**Versions and platforms**

- A CLI newer than the tested version works and shows the "not yet tested" warning.
- The provider is claimed only on platforms recorded in the validation document.
- A failed resume during an access-mode change tells the user that the conversation continues from the transcript.
- Deleting a thread removes its native session files from bigbud's profile and nothing else.

**Regression and evidence**

- Devin and Cursor behaviour and tests are unchanged.
- Focused checks pass.
- The validation document records live evidence for each claimed capability.

## Plan Validity

- Written against bigbud `dev` at `663c6f755b` and upstream `3786c7d240`. Re-check paths and line numbers before starting.
- External facts were read on 18–19 December 2026.
- Revalidate if any of these happen:
  - Antigravity changes its ACP server, profile flags, keyring behaviour, terms or sign-in;
  - upstream materially changes its Antigravity provider;
  - bigbud's shared ACP runtime, the reactor's restart and replay rules, or the optional seam change;
  - Phase 0 contradicts an assumption.

## Handoff Notes

**Order.**

1. Phase 2a and Phase 0a can start now. Phase 2a can be committed on its own.
2. Phase 0a must pass before Phase 2b. Phase 0b needs the user's go-ahead for its billable prompts and must pass before Phases 1, 3 and 4.
3. Phase 2b can be committed on its own. Phases 1, 3 and 4 are committed together, unless the smaller first commit described in Phase 1 proves safe.
4. Phase 5 comes last.

Ask before every commit. Use `@fork-upstream-adapter` for every ported file: read the upstream source, understand it, adapt it, verify it. No copy-paste transplants.

**Settled. Do not reopen without new evidence.**

- Transport is `agy acp`.
- Adapt upstream's provider, trimmed as in the port map and Non-Goals.
- Provider id `antigravity`, display name "Antigravity".
- Optional seam, disabled by default, local workspaces only.
- The user's own `agy` (D1), and a private bigbud profile (D2).
- bigbud never reads, copies or parses credentials.
- Access modes follow D4: native `default` or `plan` only, permissions answered from policy, questions never answered automatically, no `allow_always`.
- Continuity follows D5: a resume cursor through `session/resume` on starts that reuse the cursor (revive and access-mode restarts), and fresh replay after a stop or restart. Antigravity stays out of `FRESH_REPLAY_EXCLUDED_PROVIDERS`.
- The live model catalog is authoritative: no custom models and no silent fallback.
- Skills are discovered automatically like other providers' (D7). Rules and MCP config from `~/.gemini` stay deferred.
- v1 claims macOS only until other platforms are exercised (D8).
- Plans live in `docs/plans/`.

**Left to Phase 0 evidence.**

- D3(a) or D3(b).
- Exact mode and option ids.
- The question payload shape.
- Whether eager MCP works.
- The cancel bound.
- How signed-out `authenticate` behaves, and whether the fake `SSH_CONNECTION` is needed.
- Whether agy continues interrupted turns by itself after resume, and what arrives after a prompt ends.
- Whether one process can serve several sessions (G11), and the launch time and memory numbers.
- Whether global skills load in the private profile, and the `skills.json` shape (G12).
- Whether an API failure is recognisable over ACP (G13).

**Phase 0 results.** See [the qualification record](../validation/antigravity-acp-qualification-2026-12-21.md) and the assumptions table. Remaining blockers are the USER DECISION NEEDED items in Open Questions.

## Open Questions

None block Phase 2a. These defaults were taken without asking and are the user's to overturn:

1. **Private profile (D2) or the user's own profile.** Using the user's profile would carry over their rules and history, but discovery and conversations would then write into their real conversation list, with the eviction risk.
2. **Shared-keyring sign-in (D3(a)) first, terminal sign-in (D3(b)) as the fallback.** The alternative is porting upstream's in-app sign-in now, about 1,100 more lines plus new RPC, contracts and UI.
3. **How access-mode changes work (D4, D5).** v1 keeps bigbud's restart on every access-mode change and resumes the native session with the cursor. There are two alternatives:
   - **A live access-mode switch**, as upstream does. This needs a new adapter method, a reactor capability and a `ProviderSendTurnInput` change. It avoids relaunching agy (about 1 GB unpacked) on every toggle, and the risk of losing the resume. It is a larger change to shared code.
   - **`fresh-restart`**, as CliProxy does. It is simpler, but every access-mode change silently continues on an empty native session, because the reactor does not replay for an active session.

Phase 0 raised these (21 December 2026, [evidence](../validation/antigravity-acp-qualification-2026-12-21.md)):

- **USER DECISION NEEDED (G11 passed at idle):** keep one `agy acp` process per session as planned, or move to one shared process. Shared: about 210 MB for two sessions against about 200 MB each, but it changes the adapter's process ownership and concurrent prompts were not tested.
- **USER DECISION NEEDED (G13 not tested):** accept "some non-quota API failures look like a normal completed turn" as a named v1 exception, or port upstream's log reader first.
- **USER DECISION NEEDED (G6, G7 partial):** approve one more billable prompt (`just server-antigravity-qualify --billable --only billablePrompt`) to record the `elicitation/create` payload, the MCP tool name and its approval, and the file-write permission before Phase 3.
- **Access-mode switch (item 3) new input:** a relaunch costs about 1 s and 200 MB, not a 1 GB unpack.
- **Applied from evidence, for awareness (D7):** project `.gemini/skills` is not listed, because agy 1.6.1 does not load it in the private profile.

The earlier list of possible questions:

- whether to ship without orchestration tools if G7 fails completely;
- whether to move to a shared `agy acp` process if G11 passes;
- whether to ship project skills only if G12 shows global skills cannot load in the private profile;
- if G13 fails, whether to accept "some API failures look like a normal completed turn" as a named v1 exception, or to port upstream's log reader first.

## Decisions Recorded After Phase 0 (21 December 2026)

The user decided the Phase 0 questions:

- **G11:** one `agy acp` process per session in v1. A shared process is deferred.
- **G13:** accepted as a named v1 limitation, documented in the user docs. Upstream's log reader is deferred.
- **G6/G7:** one more billable prompt was run. Questions arrive as `elicitation/create` (form, `q1` with `oneOf` 1-based indexes plus `q1_other`). bigbud MCP tools are named `mcp_<server>_<tool>` and ask for permission in `approval-required`. See the validation document's follow-up section. Phase 3 follows these shapes; the earlier `interaction_` permission-request shape is not used by 1.6.1.
