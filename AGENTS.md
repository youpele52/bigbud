# AGENTS.md

## Task Completion Requirements

- Before task completion and each commit, pass focused file-length, formatting, lint, type checks, and relevant tests for changed files and affected packages.
- Enforce the 400-line source/test limit directly; use explicit formatter/linter paths and configured package typechecks. Root `bun lint` includes an unscoped length scan.
- **Ask and wait for approval before any full-suite or repository-/workspace-wide checks**, including formatting, lint, types, tests, and length scans—even before commits.
- Documentation-only changes need focused formatting and document/link checks; code checks are not applicable unless code or its configuration changes.
- **NEVER run `bun test`.** Run focused Vitest tests through `bun run`; root `bun run test` requires full-suite approval.
- Rust changes need formatting, Clippy, and relevant tests scoped to affected crates; workspace-wide checks require approval.
- Report check scope and failures honestly; resolve task-related failures without changing unrelated work or claiming blocked checks passed.
- Obtain fresh approval before every commit or push; that approval does not authorize broad validation, or vice versa.

## Core Priorities

1. Performance first.
2. Reliability first.
3. Keep behavior predictable under load and during failures (session restarts, reconnects, partial streams).

If a tradeoff is required, choose correctness and robustness over short-term convenience.

## Maintainability

Long term maintainability is a core priority. Before adding new functionality, check for shared logic that can be extracted to a separate module. Duplicate logic across multiple files is a code smell. Don't be afraid to change existing code. Don't take shortcuts by just adding local logic to solve a problem.

**File length limit:** Every authored source and test code file must be **400 lines or fewer**. This is a formal hard limit for TypeScript, TSX, JavaScript, Rust, and every other code language in the repository. Existing violations are cleanup debt; any file that is added or materially edited must be split by concern before the task is complete. Use the repository's dot-notation pattern (`Foo.ts`, `Foo.logic.ts`, `Foo.utils.ts`, and the equivalent Rust module layout). Generated outputs must be split at their generator/source boundary rather than hand-edited, and their generators should prefer outputs that also respect this limit.

## Package Roles

- `apps/server`: `@bigbud/server`. Node.js/Bun WebSocket server. Starts provider sub-processes, serves the React web app, manages provider sessions. Use `--filter=@bigbud/server` in turbo commands.
- `apps/web`: `@bigbud/web`. React/Vite UI. Owns session UX, conversation/event rendering, and client-side state. Connects to the server via WebSocket at `/ws?token=<value>`.
- `apps/desktop`: `@bigbud/desktop`. Electron desktop shell. Embeds the web app and provides native capabilities.
- `apps/marketing`: `@bigbud/marketing`. Astro-based marketing website.
- `packages/contracts`: `@bigbud/contracts`. Schema-only — no runtime logic. Has both a barrel `src/index.ts` (legacy) and subpath exports. Prefer direct subpath imports for new code: `import { ... } from "@bigbud/contracts/orchestration/..."`. TypeScript resolves directly to source (`"types": "./src/index.ts"`), no build needed for ESM consumers.
- `packages/shared`: `@bigbud/shared`. Runtime utilities. **No barrel index** — always use subpath exports: `@bigbud/shared/git`, `@bigbud/shared/String`, `@bigbud/shared/Net`, etc.

## Developer Commands

See [docs/COMMANDS.md](docs/COMMANDS.md) for the central command reference: all root/workspace Bun commands, their just equivalents, and focused invocation examples. Save new or changed commands there and keep the root `justfile` in sync. Bun scripts remain the source of truth for workflow implementation. Run `just` or `just --list` to discover commands. Aliases do not bypass the approval and check-scope rules above.

| Common task                  | Bun                       | just                   |
| ---------------------------- | ------------------------- | ---------------------- |
| Install dependencies         | `bun install`             | `just install`         |
| Start development stack      | `bun run dev`             | `just dev`             |
| Start desktop development    | `bun run dev:desktop`     | `just dev-desktop`     |
| Start server development     | `bun run dev:server`      | `just dev-server`      |
| Start web development        | `bun run dev:web`         | `just dev-web`         |
| Start mobile web development | `bun run dev:mobile-web`  | `just dev-mobile-web`  |
| Build contracts              | `bun run build:contracts` | `just build-contracts` |
| Check formatting             | `bun run fmt:check`       | `just fmt-check`       |
| Lint                         | `bun run lint`            | `just lint`            |
| Check types                  | `bun run typecheck`       | `just typecheck`       |
| Run Vitest suite             | `bun run test`            | `just test`            |

Rust-specific instructions are in [crates/AGENTS.md](crates/AGENTS.md).

```sh
bun dev              # full-stack dev (contracts build → server + web in parallel)
bun dev:server       # server only
bun dev:web          # web only
bun fmt              # format (oxfmt)
bun fmt:check        # CI format check (read-only)
bun lint             # lint (oxlint)
bun typecheck        # tsc --noEmit across all packages (via turbo)
bun run test         # all tests via Vitest (via turbo) — NEVER use bun test
bun build:contracts  # build @bigbud/contracts (required before server/web if not using bun dev)
bun clean            # remove node_modules, dist, .turbo everywhere
cargo fmt --all --check                              # Rust formatting check
cargo clippy --locked --workspace --all-targets -- -D warnings  # Rust lint
cargo test --locked --workspace                      # Rust workspace tests
```

**Focused test runs:**

```sh
bun run --cwd apps/server vitest run src/path/to/file.test.ts
bun run --cwd apps/web test:browser src/path/to/file.browser.tsx  # needs installed Playwright browser
```

## Toolchain Quirks

**Formatter and linter are Oxc-based, not Biome/ESLint:**

- Formatter: `oxfmt` (config: `.oxfmtrc.json`)
- Linter: `oxlint` (config: `.oxlintrc.json`), plugins: `eslint`, `oxc`, `react`, `unicorn`, `typescript`

**Effect import-from-barrel is a TypeScript ERROR:** `@effect/language-service` is patched into both server and web tsconfigs with `importFromBarrel: "error"`. Importing from a re-export/barrel file will fail `bun typecheck`. Always import directly from source.

**`Effect.fn` naming pattern:** Prefer `Effect.fn("name")(function* (...) { ... })` over `() => Effect.gen(...)` for named top-level functions. `@effect/language-service` will flag the latter as a refactor opportunity (`TS41`).

**Route tree is auto-generated:** `apps/web/src/routeTree.gen.ts` is generated by `@tanstack/router-plugin` at Vite dev/build time. Never edit manually.

**SQLite migrations:** Adding a migration requires: (1) create file in `apps/server/src/persistence/Migrations/`, (2) import it in `Migrations.ts`, (3) add to `migrationEntries`. No separate migration script — runs automatically on server startup.

**`bun dev` depends on `@bigbud/contracts#build`** per `turbo.json`. If contracts fail to build, the entire dev command fails. Run `bun build:contracts` to debug contracts in isolation.

**Server tests are intentionally sequential:** `apps/server/vitest.config.ts` sets `fileParallelism: false` and `testTimeout: 60_000`. Server tests exercise SQLite, git, and orchestration runtimes — parallelism causes flakes.

**Path alias:** `~/*` → `apps/web/src/*` (in both tsconfig and Vite config).

**`@bigbud/web` is a devDependency of `apps/server`:** In dev, the server proxies to the Vite dev server. In production, it embeds `dist/client/`.

**Env var naming:** Prefer `BIGBUD_*` env vars in new docs, examples, and runtime configuration. Legacy `T3CODE_*` names remain compatibility aliases only where the code still dual-reads them.

## Providers

Four providers are fully implemented:

- **Codex** (`CodexAdapter.ts`) — JSON-RPC over stdio via `codex app-server`, one process per session
- **Claude** (`ClaudeAdapter.ts`) — via `@anthropic-ai/claude-agent-sdk`
- **Copilot** (`CopilotAdapter.ts`) — via `@microsoft/copilot-sdk` (v2), which spawns the managed or configured Copilot runtime over stdio
- **OpenCode** (`provider/Layers/OpencodeV2/`) — via `@opencode/client` (V2 only); `OpencodeV2ServerManager` coalesces sessions onto shared `opencode` processes (unlike Codex, which is per-session). The legacy `@opencode-ai/sdk` provider is removed; historical `opencode` threads stay readable but never launch it

Key server files:

- Session/turn lifecycle (Codex): `apps/server/src/codex/codexAppServerManager.ts`
- Provider dispatch: `apps/server/src/provider/Layers/ProviderService.ts`
- WebSocket RPC routing: `apps/server/src/ws/ws.ts`
- Web app consumes orchestration domain events on channel `orchestration.domainEvent`

## Conventions

- Effect service implementations are named `*Live` (e.g. `GitManagerLive`); services without suffix (e.g. `GitManager`). Both live in `Layers/` subdirectories.
- Complex server modules are split by concern with dot-notation: `FooAdapter.ts`, `FooAdapter.session.ts`, `FooAdapter.stream.ts`, `FooAdapter.stream.mapEvent.ts`, etc.
- New packages must use explicit subpath exports only — no barrel index.
- The project name is always lowercase: **bigbud** (not bigBud, BigBud, or BigBud). This applies to all conversation, documentation, and code unless explicitly permitted by the user.

## UI Conventions

**Font sizes:** All shadcn/ui components must use `text-sm` (14px) as the default font size. This matches the app's base font size of 14px set in `apps/web/src/index.css`.

- Buttons: `text-sm` (default in `apps/web/src/components/ui/button.tsx`)
- Inputs, selects, menus: `text-sm`
- Secondary/muted text: `text-xs` (12px) for labels, captions, and helper text
- Never use `text-base` (16px) in UI components — it will appear too large
- Toast and provider-status semantics: blue for working/in-progress, green for done, amber for warnings or non-fatal issues, and red for failures. Toast type must express severity even when no icon is rendered.

## Keybindings

Default keybindings (defined in `packages/shared/src/keybindings.defaults.ts`):

| Shortcut                      | Action                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `mod+j`                       | Toggle terminal (outside the terminal, or on macOS)                          |
| `mod+shift+j`                 | Toggle terminal panel                                                        |
| `mod+b`                       | Toggle sidebar (outside the terminal, or on macOS)                           |
| `mod+,`                       | Toggle settings                                                              |
| `mod+f`                       | Toggle search (outside the terminal) / find in terminal (when focused)       |
| `mod+d`                       | Split terminal right (when terminal is focused)                              |
| `mod+shift+d`                 | Split terminal bottom (when terminal is focused)                             |
| `mod+w`                       | Close right-panel tab (outside the terminal) / close terminal (when focused) |
| `mod+g`                       | Toggle Git panel (outside the terminal, or on macOS)                         |
| `mod+shift+g`                 | Toggle diff bar                                                              |
| `mod+shift+b`                 | Toggle browser panel                                                         |
| `mod+shift+e`                 | Toggle files panel                                                           |
| `alt+mod+b`                   | Toggle right panel (outside the terminal, or on macOS)                       |
| `mod+t`                       | Open right-panel switcher (outside the terminal, or on macOS)                |
| `mod+p`                       | Toggle command palette (outside the terminal, or on macOS)                   |
| `mod+l`                       | Focus chat composer (outside the terminal, or on macOS)                      |
| `mod+n`                       | New chat (outside the terminal) / new terminal tab (when focused)            |
| `mod+alt+n`                   | New local chat (outside the terminal)                                        |
| `mod+shift+n`                 | Toggle notes                                                                 |
| `mod+shift+s`                 | Toggle Sidecar                                                               |
| `mod+shift+t`                 | Toggle Tasks/Plan card                                                       |
| `mod+o`                       | Open project picker (outside the terminal, or on macOS)                      |
| `mod+shift+o`                 | Open in favorite editor                                                      |
| `mod+shift+[` / `mod+shift+]` | Navigate previous/next thread                                                |
| `mod+1` ... `mod+9`           | Jump to the first 9 visible thread slots in the sidebar                      |

`mod` resolves to `Cmd` on macOS and `Ctrl` on Windows/Linux. See [docs/KEYBINDINGS.md](docs/KEYBINDINGS.md) for the complete current defaults and configuration rules.

## Reference Repos

- Open-source Codex repo: https://github.com/openai/codex
- Codex-Monitor (Tauri, feature-complete reference): https://github.com/Dimillian/CodexMonitor
- Codex App Server docs: https://developers.openai.com/codex/sdk/#app-server

## Upstream Sync (t3code fork)

bigbud is a purposeful fork of https://github.com/pingdotgg/t3code that has **intentionally diverged** — it has its own conventions, patterns, and features not present upstream. Changes from t3code cannot be copied directly; they must be read, understood, and adapted.

For any task involving upstream t3code changes, use [`@fork-upstream-adapter`](.opencode/agents/fork-upstream-adapter.md) — it enforces the read → understand → adapt → verify workflow and prevents direct copy-paste transplants.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.

<!-- END:turborepo-agent-rules -->
