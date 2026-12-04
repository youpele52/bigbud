/**
 * Wrappers for providers whose hooks come from an opt-in bigbud-owned file (Copilot, OpenCode):
 * the native launcher only adds the private hook environment, never arguments.
 */

/** POSIX (bash/zsh) wrapper; `exists` tests for a user function or alias of the same name. */
export function posixNativeLaunchWrapper(
  name: string,
  skip: string,
  exists: (name: string) => string,
): string {
  return `if ! ${exists(name)}; then
${name}() {
  if [[ -n "$BIGBUD_TERMINAL_AGENT_HOOKS" && -n "$BIGBUD_TERMINAL_LAUNCH_SOCKET" \\
    && -n "$BIGBUD_TERMINAL_LAUNCH_TOKEN" && "$BIGBUD_TERMINAL_LAUNCHER_BINARY" == /* \\
    && -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY" ]] \\
    && ! __bigbud_agent_args_skip "${skip}" "$@"; then
    local __bigbud_executable
    if [[ -n "$ZSH_VERSION" ]]; then
      __bigbud_executable="$(whence -p ${name})"
    else
      __bigbud_executable="$(type -P ${name})"
    fi
    if [[ "$__bigbud_executable" == /* ]]; then
      "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-${name} "$__bigbud_executable" "$@"
      return $?
    fi
  fi
  command ${name} "$@"
}
fi
`;
}

export function fishNativeLaunchWrapper(name: string, skip: string): string {
  return `if not functions -q ${name}
  function ${name} --wraps ${name}
    if set -q BIGBUD_TERMINAL_AGENT_HOOKS; and set -q BIGBUD_TERMINAL_LAUNCH_SOCKET; and set -q BIGBUD_TERMINAL_LAUNCH_TOKEN; and set -q BIGBUD_TERMINAL_LAUNCHER_BINARY; and string match -q '/*' -- $BIGBUD_TERMINAL_LAUNCHER_BINARY; and test -x "$BIGBUD_TERMINAL_LAUNCHER_BINARY"; and not __bigbud_agent_args_skip '${skip}' $argv
      set -l executable (command -s ${name})
      if string match -q '/*' -- $executable
        "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-${name} $executable $argv
        return $status
      end
    end
    command ${name} $argv
  end
end
`;
}
