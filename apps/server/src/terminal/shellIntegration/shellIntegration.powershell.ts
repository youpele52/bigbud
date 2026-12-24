import path from "node:path";
import { AGENT_SKIP_LISTS } from "./shellIntegration.agents.ts";

/** Relative path of the PowerShell integration inside the integration directory. */
export const POWERSHELL_INTEGRATION_FILE = path.join("powershell", "bigbud.ps1");

const PROVIDERS = ["claude", "codex", "copilot", "opencode", "omp", "pi"] as const;

/**
 * Agent wrappers for Windows PowerShell panes. Each calls the real tool unchanged unless this
 * pane carries a private launch registration; an existing user function or alias of the same
 * name wins, and non-interactive subcommands are never routed through the launcher.
 */
export function powershellScript(): string {
  const wrappers = PROVIDERS.map(
    (
      name,
    ) => `if (-not (Get-Command -Name ${name} -CommandType Function, Alias -ErrorAction SilentlyContinue)) {
  function global:${name} { __bigbud_agent_launch '${name}' '${AGENT_SKIP_LISTS[name]}' $args }
}`,
  ).join("\n");
  return `# bigbud: terminal agent hooks for this PowerShell pane. Carries no content.
if (-not ($env:BIGBUD_TERMINAL_AGENT_HOOKS -and $env:BIGBUD_TERMINAL_LAUNCH_SOCKET -and
    $env:BIGBUD_TERMINAL_LAUNCH_TOKEN -and $env:BIGBUD_TERMINAL_LAUNCHER_BINARY -and
    [System.IO.Path]::IsPathRooted($env:BIGBUD_TERMINAL_LAUNCHER_BINARY) -and
    (Test-Path -LiteralPath $env:BIGBUD_TERMINAL_LAUNCHER_BINARY -PathType Leaf))) { return }

function global:__bigbud_agent_skip([string]$Skip, [object[]]$Arguments) {
  if ($Skip -eq '${AGENT_SKIP_LISTS.opencode}') {
    if ($Arguments.Count -lt 4 -or $Arguments[0] -cne 'run' -or $Arguments[1] -cne '--standalone' -or
        $Arguments[2] -cnotin '--session','-s' -or $Arguments[3] -cnotmatch '^ses_[A-Za-z0-9_-]{1,124}\\z') { return $true }
    for ($i = 4; $i -lt $Arguments.Count; $i++) {
      if (([string]$Arguments[$i]).StartsWith('-')) { return $true }
    }
    return $false
  }
  $names = $Skip -split '\\|'
  foreach ($argument in $Arguments) {
    if ($names -contains [string]$argument) { return $true }
    if (-not ([string]$argument).StartsWith('-')) { return $false }
  }
  return $false
}

function global:__bigbud_agent_launch([string]$Name, [string]$Skip, [object[]]$Arguments) {
  $executable = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $executable -or (__bigbud_agent_skip $Skip $Arguments)) {
    & (Get-Command -Name $Name -CommandType Application | Select-Object -First 1) @Arguments
    return
  }
  & $env:BIGBUD_TERMINAL_LAUNCHER_BINARY "--terminal-launch-$Name" $executable.Source @Arguments
}

${wrappers}
`;
}

const OWN_COMMAND_ARGS = /^-(c|command|f|file|e|ec|encodedcommand|noexit)$/iu;

/**
 * Arguments that load the integration into a default PowerShell launch, or `undefined` when
 * the shell is not PowerShell or the user already chose what it runs.
 */
export function powershellIntegrationArgs(
  shell: string,
  args: ReadonlyArray<string> | undefined,
  integrationFile: string | undefined,
): ReadonlyArray<string> | undefined {
  if (!integrationFile || !/^(pwsh|powershell)(\.exe)?$/iu.test(path.win32.basename(shell)))
    return undefined;
  if ((args ?? []).some((arg) => OWN_COMMAND_ARGS.test(arg))) return undefined;
  return [...(args ?? []), "-NoExit", "-Command", `. '${integrationFile.replaceAll("'", "''")}'`];
}
