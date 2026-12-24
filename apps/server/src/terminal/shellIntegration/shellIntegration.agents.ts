import {
  fishNativeLaunchWrapper,
  posixNativeLaunchWrapper,
} from "./shellIntegration.agents.native.ts";
/**
 * Thin agent wrappers defined only inside bigbud panes (by the pane shell integration). Each adds
 * a completion hook at launch without touching the user's files, and calls the real binary
 * unchanged when the setting is off, the flag is unsupported, the user already configured the
 * hook, or the invocation is non-interactive. Existing user functions of the same name win.
 */

/** Claude Code subcommands and flags that never run an interactive turn. */
const CLAUDE_SKIP =
  "mcp|config|doctor|update|upgrade|install|setup-token|plugin|plugins|migrate-installer|auth|agents|-p|--print|-v|--version|-h|--help";
/** Codex subcommands that are not the interactive TUI. */
const CODEX_SKIP =
  "exec|e|login|logout|mcp|mcp-server|app-server|completion|sandbox|debug|apply|a|doctor|features|cloud|help|-h|--help|-V|--version";

/** GitHub Copilot CLI subcommands and flags that never run an interactive session. */
const COPILOT_SKIP = "help|version|login|logout|mcp|update|-p|--prompt|-h|--help|-v|--version";

/** Positive argv gate matching private_opencode_root, not a subcommand denylist. */
const OPENCODE_SKIP = "opencode-private-run";

const OMP_SKIP = "-p|--print|--mode|--no-extensions|--no-tools|--no-ui|-h|--help|-v|--version";

/** zsh and bash share POSIX function syntax; `exists` tests for a user function or alias. */
export function posixAgentWrappers(exists: (name: string) => string): string {
  return `
__bigbud_agent_args_skip() {
  local skip="$1"; shift
  local arg
  if [[ "$skip" == "${OPENCODE_SKIP}" ]]; then
    [[ $# -ge 4 && "$1" == run && "$2" == --standalone && ( "$3" == --session || "$3" == -s ) \
      && "$4" =~ ^ses_[A-Za-z0-9_-]+$ && \${#4} -le 128 ]] || return 0
    shift 4
    for arg in "$@"; do [[ "$arg" == -* ]] && return 0; done
    return 1
  fi
  for arg in "$@"; do
    case "|$skip|" in *"|$arg|"*) return 0 ;; esac
    case "$arg" in -*) ;; *) return 1 ;; esac
  done
  return 1
}
__bigbud_has_settings_arg() {
  local arg
  for arg in "$@"; do
    case "$arg" in --settings|--settings=*) return 0 ;; esac
  done
  return 1
}
__bigbud_claude_supported() {
  if [[ -z "$__bigbud_claude_probe" ]]; then
    if command claude --help 2>/dev/null | grep -q -- '--settings'; then __bigbud_claude_probe=yes
    else __bigbud_claude_probe=no; fi
  fi
  [[ "$__bigbud_claude_probe" == yes ]]
}
__bigbud_codex_supported() {
  if [[ -z "$__bigbud_codex_probe" ]]; then
    if command codex --help 2>/dev/null | grep -q -- '--config'; then __bigbud_codex_probe=yes
    else __bigbud_codex_probe=no; fi
  fi
  [[ "$__bigbud_codex_probe" == yes ]]
}
__bigbud_codex_user_notify() {
  # notify is a single value: never replace the user's own.
  grep -Eqs '^[[:space:]]*notify[[:space:]]*=' "\${CODEX_HOME:-$HOME/.codex}/config.toml"
}
if ! ${exists("claude")}; then
claude() {
  if [[ -n "$BIGBUD_TERMINAL_AGENT_HOOKS" && -r "$BIGBUD_CLAUDE_HOOKS" ]] \\
    && ! __bigbud_agent_args_skip "${CLAUDE_SKIP}" "$@" && ! __bigbud_has_settings_arg "$@" \
    && __bigbud_claude_supported; then
    if [[ -n "$BIGBUD_TERMINAL_LAUNCH_SOCKET" && -n "$BIGBUD_TERMINAL_LAUNCH_TOKEN" \
      && "$BIGBUD_TERMINAL_LAUNCHER_BINARY" == /* && -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY" ]] \
      && ! __bigbud_has_settings_arg "$@"; then
      local __bigbud_claude_executable
      if [[ -n "$ZSH_VERSION" ]]; then
        __bigbud_claude_executable="$(whence -p claude)"
      else
        __bigbud_claude_executable="$(type -P claude)"
      fi
      if [[ "$__bigbud_claude_executable" == /* ]]; then
        "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-claude "$__bigbud_claude_executable" "$@"
        return $?
      fi
    fi
    command claude --settings "$BIGBUD_CLAUDE_HOOKS" "$@"
  else
    command claude "$@"
  fi
}
fi
if ! ${exists("codex")}; then
codex() {
  if [[ -n "$BIGBUD_TERMINAL_AGENT_HOOKS" ]] \\
    && ! __bigbud_agent_args_skip "${CODEX_SKIP}" "$@" && __bigbud_codex_supported; then
    if [[ -n "$BIGBUD_TERMINAL_LAUNCH_SOCKET" && -n "$BIGBUD_TERMINAL_LAUNCH_TOKEN" \\
      && "$BIGBUD_TERMINAL_LAUNCHER_BINARY" == /* && -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY" ]]; then
      local __bigbud_codex_executable
      if [[ -n "$ZSH_VERSION" ]]; then
        __bigbud_codex_executable="$(whence -p codex)"
      else
        __bigbud_codex_executable="$(type -P codex)"
      fi
      if [[ "$__bigbud_codex_executable" == /* ]]; then
        "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-codex "$__bigbud_codex_executable" "$@"
        return $?
      fi
    fi
    if [[ -n "$BIGBUD_CODEX_NOTIFY" ]] && ! __bigbud_codex_user_notify; then
      command codex -c "notify=$BIGBUD_CODEX_NOTIFY" "$@"
      return $?
    fi
  fi
  command codex "$@"
}
fi
${posixNativeLaunchWrapper("copilot", COPILOT_SKIP, exists)}${posixNativeLaunchWrapper("omp", OMP_SKIP, exists)}${posixNativeLaunchWrapper("pi", OMP_SKIP, exists)}${posixNativeLaunchWrapper("opencode", OPENCODE_SKIP, exists)}`;
}

export function fishAgentWrappers(): string {
  return `
function __bigbud_has_settings_arg
  for arg in $argv
    if test "$arg" = --settings; or string match -q -- '--settings=*' $arg; return 0; end
  end
  return 1
end
function __bigbud_agent_args_skip
  if test "$argv[1]" = '${OPENCODE_SKIP}'
    test "$argv[2]" = run; and test "$argv[3]" = --standalone; and contains -- "$argv[4]" --session -s; and string match -rq -- '^ses_[A-Za-z0-9_-]{1,124}\\z' "$argv[5]"; or return 0
    for arg in $argv[6..-1]
      if string match -q -- '-*' "$arg"; return 0; end
    end
    return 1
  end
  set -l skip (string split '|' -- $argv[1])
  for arg in $argv[2..-1]
    if contains -- $arg $skip; return 0; end
    if not string match -q -- '-*' $arg; return 1; end
  end
  return 1
end
if not functions -q claude
  function claude --wraps claude
    if set -q BIGBUD_TERMINAL_AGENT_HOOKS; and test -r "$BIGBUD_CLAUDE_HOOKS"; and not __bigbud_agent_args_skip '${CLAUDE_SKIP}' $argv; and not __bigbud_has_settings_arg $argv; and command claude --help 2>/dev/null | string match -q -- '*--settings*'
      if set -q BIGBUD_TERMINAL_LAUNCH_SOCKET; and set -q BIGBUD_TERMINAL_LAUNCH_TOKEN; and set -q BIGBUD_TERMINAL_LAUNCHER_BINARY; and string match -q '/*' -- $BIGBUD_TERMINAL_LAUNCHER_BINARY; and test -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY"; and not __bigbud_has_settings_arg $argv
        set -l claude_executable (command -s claude)
        if string match -q '/*' -- $claude_executable
          "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-claude $claude_executable $argv
          return $status
        end
      end
      command claude --settings "$BIGBUD_CLAUDE_HOOKS" $argv
    else
      command claude $argv
    end
  end
end
if not functions -q codex
  function codex --wraps codex
    set -l config (set -q CODEX_HOME; and echo $CODEX_HOME; or echo $HOME/.codex)/config.toml
    if set -q BIGBUD_TERMINAL_AGENT_HOOKS; and not __bigbud_agent_args_skip '${CODEX_SKIP}' $argv; and command codex --help 2>/dev/null | string match -q -- '*--config*'
      if set -q BIGBUD_TERMINAL_LAUNCH_SOCKET; and set -q BIGBUD_TERMINAL_LAUNCH_TOKEN; and set -q BIGBUD_TERMINAL_LAUNCHER_BINARY; and string match -q '/*' -- $BIGBUD_TERMINAL_LAUNCHER_BINARY; and test -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY"
        set -l codex_executable (command -s codex)
        if string match -q '/*' -- $codex_executable
          "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-codex $codex_executable $argv
          return $status
        end
      end
      if set -q BIGBUD_CODEX_NOTIFY; and not grep -Eqs '^[[:space:]]*notify[[:space:]]*=' $config
        command codex -c "notify=$BIGBUD_CODEX_NOTIFY" $argv
        return $status
      end
    end
    command codex $argv
  end
end
${fishNativeLaunchWrapper("copilot", COPILOT_SKIP)}${fishNativeLaunchWrapper("omp", OMP_SKIP)}${fishNativeLaunchWrapper("pi", OMP_SKIP)}${fishNativeLaunchWrapper("opencode", OPENCODE_SKIP)}`;
}

export const AGENT_SKIP_LISTS = {
  claude: CLAUDE_SKIP,
  codex: CODEX_SKIP,
  copilot: COPILOT_SKIP,
  opencode: OPENCODE_SKIP,
  omp: OMP_SKIP,
  pi: OMP_SKIP,
} as const;
