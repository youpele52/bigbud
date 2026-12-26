# Reliable text generation: one model chain for every internal operation

Date: 2026-12-25. Status: approved with decisions below. Branch: `dev`.

## Decisions (user, 2026-12-25)

- Unset text generation model **follows the most recent successful model automatically**
  ("Automatic — <model>"); nothing is written into the setting.
- Chain: **text gen model → most recent success in any thread → this thread's last success**.
- Voice uses the same chain; the "Use chat model as fallback" switch is removed. Voice sends
  **only the text to clean up / summarize plus the instructions**: no thread history, project
  context, tools or other data.

## Status (2026-12-25)

- Done (uncommitted): A (stored as `<stateDir>/text-generation/recent-model.json`, not a
  SQLite row, so older installed builds can still open the database), B, C (in-memory notice
  queue + `server.claimTextGenerationFallbacks` RPC, toast through
  `MetadataWarningToastCoordinator`), D1–D5, voice summary/cleanup routed through the chain
  in an empty private folder with only the text and instructions, "Use chat model as
  fallback" switch removed, dictation cleanup wait raised to 8 s, `default[1m]` model id fix.
- D3 detail: the durable pipeline keeps two stages; its fallback stage now captures the recent
  model (when it differs from the set model and its identity is proven), else the thread's own.
- Review fixes: only chat turns (Codex, Claude, Oh My Pi, local) set the recent model; the
  toast is skipped when the set model was never called (unsupported, disabled, mid-update);
  every attempt except the last is capped (`fallbackAfterMs`) so a hanging model gives way;
  cleanup consent follows the setting (or Automatic), not the model Automatic resolves to;
  terminal suggestions UI follows the same chain as the server.
- Follow-ups (same day): read-aloud defaults to Full response for new installs (saved
  `voice.json` files keep their stored mode); Settings shows "Automatic · <model>" via
  `server.getRecentSuccessfulModel` and hides reasoning options while Automatic; Codex voice
  runs add `CODEX_TOOL_FREE_ARGS` (no shell, user config, apps, plugins, hooks, memories, web
  search or skills); Cursor implements both voice operations (read-only "ask" mode, empty
  folder); a set model that only exceeds `fallbackAfterMs` no longer triggers the toast.
- OpenCode V2 voice (restored with disposable sessions): voice sessions carry
  `bigbud_disposable: "true"`. When the caller gives up after dispatch, bigbud interrupts the
  session, reads it back to prove ownership and removes it on a fresh 5 s deadline, then frees
  the capacity; if removal fails it is retained as before. Disposable sessions older than
  10 minutes (crash or failed removal) are not counted and are swept on the next V2 request.
  Durable operations (titles, summaries, Git text) keep the retain-on-uncertainty rule.
- Remaining limits: Codex still loads a global `$CODEX_HOME/AGENTS.md` if present (no
  per-run switch); Cursor cannot disable its built-in read-only tools and ignores a failed
  switch to "ask" mode; Codex older than 0.150 rejects the tool-free flags, so voice falls back
  to the next model (with a toast).

## Goal

Every internal text-generation operation uses the same model chain and stops failing when
a working model exists:

1. **The text generation model** the user set in Settings → AI.
2. If it is not set, the **model most recently used successfully in any thread** acts as the
   text generation model automatically.
3. If the set model fails, the operation falls back to the most recently successful model.
   The setting is **not** changed; a toast asks the user to update it.

Ollama is not part of this design. Spoken summaries and dictation cleanup move off their
local-Ollama and API-key-only paths onto the same chain as everything else.

## Why (evidence)

- Spoken summaries failed for every long reply: they accept only a local Ollama model or a
  direct API key (`apps/server/src/voice/summaryGenerate.routes.ts`), and the user's setup is a
  Codex text model on ChatGPT sign-in plus Claude on a subscription (`default` model).
- There is no cross-thread "recently successful model". The fallback is per thread only
  (`apps/server/src/git/Layers/InternalTextGeneration.success.ts:12-22`), so a new thread or a
  thread-less operation (Git text) has nothing to fall back to.
- `textGenerationModelSelection` defaults to `null` and is never filled
  (`packages/contracts/src/core/settings.ts:314-316`).
- Each operation picks its model separately; handoff, voice and thread metadata bypass the
  shared router (inventory below).

## Current inventory

| #   | Operation                           | Uses router?                                   | Today's chain                                              | Failure UX today            |
| --- | ----------------------------------- | ---------------------------------------------- | ---------------------------------------------------------- | --------------------------- |
| 1   | Commit message (+ branch)           | yes                                            | setting → thread success; error if neither                 | "Action failed" toast       |
| 2   | PR title/body                       | yes                                            | same                                                       | "Action failed" toast       |
| 3   | Worktree branch rename (first turn) | yes                                            | same; deferred if neither                                  | silent (activity only)      |
| 4   | Thread title                        | own durable pipeline                           | setting ×2 → thread success; waits up to 30 min if neither | metadata warning toast      |
| 5   | Thread elevator summary             | own durable pipeline                           | same as 4                                                  | metadata warning toast      |
| 6   | Generated prompt suggestion         | yes                                            | setting → thread success; skipped if neither               | silent                      |
| 7   | Terminal command suggestion         | yes, no fallback                               | setting only                                               | silent                      |
| 8   | Handoff document                    | policy only, own CLI calls (Claude/Codex only) | setting → thread success                                   | "Handoff failed" toast      |
| 9   | Voice dictation cleanup             | no                                             | Codex + local Ollama only                                  | silent, raw text kept       |
| 10  | Spoken summary (read aloud)         | no                                             | local Ollama → reply's model via API key only              | amber "Summary unavailable" |

Key files: `apps/server/src/git/Layers/RoutingTextGeneration.ts`,
`apps/server/src/git/Layers/InternalTextGenerationPolicy.ts`,
`apps/server/src/orchestration/Layers/ThreadMetadataGeneration.*.ts`,
`apps/server/src/ws/wsHandoffJobs.ts`, `apps/server/src/voice/*`,
`apps/server/src/terminal/commandSuggestions/CommandSuggestionAi.ts`,
`apps/server/src/orchestration/Layers/PromptSuggestionReactor.ts`.

## Design

### A. Track the most recently successful model (server, durable)

- New persisted record `recent_successful_model` (single row: model selection JSON, provider,
  updated_at) via a new SQLite migration (create file, import in `Migrations.ts`, add to
  `migrationEntries`).
- Written on every successful chat turn by the existing recorder
  (`ProviderRuntimeIngestion.successfulModel.ts`, already fires on `turn.completed` /
  `completed`), and on every successful internal text-generation attempt.
- Read through a small Effect service `RecentSuccessfulModel` with an in-memory cache, so no
  operation ever queries `projection_turns` (no suitable index; the user database is ~16 GB).
- Only local, enabled, routable providers are recorded (same guard as
  `isRoutableProviderSelection`).

### B. One candidate chain for all operations

Extend `internalTextGenerationCandidates` / `runInternalTextGeneration`:

```
candidates = dedupe([
  setting ?? recentSuccessful,      // effective text generation model
  recentSuccessful,                 // fallback when the setting fails
  threadSuccessful,                 // kept: the thread's own last success, if different
])
```

- Max three distinct attempts, same retry rules as today (no retry for invalid input,
  cancellation, uncertain outcomes).
- Each operation keeps its own time budget; fallback attempts share it.
- The router reads `RecentSuccessfulModel` itself, so callers stop computing
  `setting ?? lastSuccessfulThreadModel(...)` individually (removes duplicated logic in
  `GitManager.runStackedAction.ts`, `firstTurn.ts`, `PromptSuggestionReactor.ts`,
  `wsHandoffJobs.ts`).

### C. "Update your text generation model" toast

- When the **set** model fails and a fallback succeeds, the server records a
  `text-generation-model-fallback` warning (operation, failed model, model used). Generalize
  the existing `thread_metadata_generation_warnings` + `MetadataWarningToastCoordinator`
  flow rather than adding a second toast system.
- Toast (amber, per UI conventions): "Your text generation model isn't working. bigbud used
  <model> instead. Update it in Settings → AI." with a link to
  `/settings/ai#text-generation-model`.
- Rate limit: once per failed model per app session (and again after the setting changes).
- No toast when the setting is unset and the automatic model is used — that is expected.

### D. Bring every operation onto the chain

1. **Git commit/PR/branch:** drop the "Choose a text-generation model" hard error when a
   recent model exists; error only if no candidate exists at all.
2. **Worktree branch rename:** no longer deferred when a recent model exists.
3. **Thread title / summary (durable pipeline):** use the recent model as the primary when the
   setting is unset (instead of waiting up to 30 minutes), and as an extra fallback after the
   primary attempts. Keep its execution-identity checks (local target, provable account).
4. **Prompt suggestions:** use the chain (fix the misleading module comment).
5. **Terminal command suggestions:** use the chain, still within the 10 s budget; fallback only
   to providers in `TERMINAL_COMMAND_AI_PROVIDERS`.
6. **Handoff:** read candidates from the shared chain. It keeps its own Claude/Codex CLI
   executor; candidates on other providers are skipped.
7. **Dictation cleanup:** new router operation `generateDictationCleanup` (structured output:
   drop IDs), replacing the Ollama-only path in `voice/cleanupAdapter.ts`. Keeps the existing
   validation of the result and the offline-rules fallback.
8. **Spoken summary:** new router operation `generateSpokenSummary`, replacing
   `summaryGenerate*.ts`, `summaryDispatch.ts`, `summaryOrigin.ts` and the Ollama path. The
   desktop private channel and the plain-text output check (`isPlainSummary`) stay. The
   "Use chat model as fallback" switch and its notice are removed (the chain replaces it), and
   the Settings → Voice description is updated.

### E. Settings UI

- When unset, the Text generation model row shows "Automatic — <recent model>" and explains it
  follows the most recently successful chat model. Reset returns to Automatic.
- The `TraitsPicker` quirk (changing traits while unset saves the display default as a real
  setting) is fixed as part of this.
- Settings copy for voice cleanup and spoken summaries no longer mentions Ollama/API keys.

### F. Supersedes the earlier "no-route" change

The uncommitted "no-route" diagnostics (14 files, this thread) become unnecessary once
summaries use the chain. They are reverted and replaced, not committed. The desktop keeps a
clear message for the rare case that no model exists at all ("No text generation model is
available yet. Send a chat message first, or set one in Settings → AI.").

## Privacy and cost note (behaviour change, approved)

Spoken summaries and dictation cleanup send only the text being processed plus the fixed
instructions to the chain's model, including subscription sessions. No thread history,
workspace, tools or attachments are included. Usage counts toward that provider's limits.

## Implementation order (each step tested before the next)

1. A: recent-model record, migration, service, recorder hook + tests.
2. B: candidate chain + router reads the service; update callers 1–6 + tests.
3. C: fallback warning + toast + tests (web browser test for the toast).
4. D7–D8: voice cleanup and spoken summary router operations; remove the Ollama/API-key paths;
   revert the no-route change + tests.
5. D3: durable metadata pipeline changes + tests.
6. E: settings UI + copy.
7. Review pass, focused checks, then ask to commit (separate commits per step group).

## Checks (focused only)

Explicit oxfmt/oxlint paths, `@bigbud/server`, `@bigbud/web`, `@bigbud/desktop` typechecks,
focused Vitest for touched modules (`bun run --cwd <pkg> vitest run <files>`), browser tests
for changed settings/toasts, 400-line limit per code file. No repository-wide runs without
approval.

## Risks / unknowns

- Claude's `default` model alias: confirm the Claude text-generation path accepts it, or record
  the resolved model id from `turn.started` instead.
- Harness start-up latency: a cold Claude/Codex text-generation call may exceed the 15 s spoken
  summary and 10 s terminal-suggestion budgets. Measure; consider warm reuse if needed.
- The durable metadata pipeline has strict account-identity rules; adding the recent model
  there is the riskiest step and is done last among server changes.
- Concurrency: many threads finishing together all write the recent-model row; last writer
  wins, which is acceptable.

## Latency measurements (2026-12-25)

Same invocation as the server's voice runners (Codex: `codex exec --ephemeral
--skip-git-repo-check -s read-only --model gpt-6-luna --config model_reasoning_effort="low"
--output-schema … --output-last-message … -`; Claude: `claude -p … --output-format json
--json-schema … --model default --setting-sources "" --tools "" --strict-mcp-config
--no-session-persistence --disable-slash-commands`), the real voice prompts, a fresh empty
`mkdtemp` folder per call, run one after another on macOS. Inputs were synthetic: a 1,637-character
reply for the summary and a 180-character dictation with 2 candidates for cleanup. Times are wall
clock from process spawn to exit, including cold start (codex-cli 0.179.0, Claude Code 2.1.358).

| Provider / model         | Operation | Run 1  | Run 2  | Run 3  | Max    | Budget (attempt cap / total) |
| ------------------------ | --------- | ------ | ------ | ------ | ------ | ---------------------------- |
| Codex `gpt-6-luna` (low) | Summary   | 3.95 s | 4.50 s | 6.12 s | 6.12 s | 22.0 s / 40 s                |
| Codex `gpt-6-luna` (low) | Cleanup   | 2.84 s | 2.99 s | 2.99 s | 2.99 s | 3.85 s / 7 s                 |
| Claude `default`         | Summary   | 3.24 s | 3.06 s | 3.20 s | 3.24 s | 22.0 s / 40 s                |
| Claude `default`         | Cleanup   | 2.98 s | 2.08 s | 2.02 s | 2.98 s | 3.85 s / 7 s                 |

Every call succeeded, and every result fit both its per-attempt cap and its total budget, so the
constants are unchanged. The 7 s cleanup budget (8 s desktop wait) holds: a first attempt that
reaches its 3.85 s cap leaves about 3.15 s, which is just enough for one more ~3 s call. Summary
has a large margin (worst case 6.1 s against 22 s). Claude `default` resolved to
`claude-opus-5-6`, and one cold call also used `claude-haiku-5-5` internally. Haiku was not timed
separately, to stay within the 12 paid calls.
