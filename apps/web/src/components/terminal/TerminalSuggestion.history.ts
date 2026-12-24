/**
 * Window-wide cache of command history per scope key (newest first), shared by every view of
 * that scope. Filled from `terminal.commandHistoryList` once per ready prompt, never per key.
 */
import {
  TERMINAL_COMMAND_HISTORY_LIST_MAX,
  type TerminalCommandHistoryListResult,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import { isEligibleTerminalCommand } from "@bigbud/shared/terminalCommandHistory";

interface ScopeCache {
  revision: string | undefined;
  commands: string[];
}

export class TerminalSuggestionHistory {
  private readonly scopes = new Map<string, ScopeCache>();

  revision(scopeKey: string | undefined): string | undefined {
    return scopeKey ? this.scopes.get(scopeKey)?.revision : undefined;
  }

  /** Applies a list result: `full` replaces, `changed` moves to the front, neither keeps. */
  apply(result: TerminalCommandHistoryListResult): void {
    const cache = this.cache(result.scopeKey);
    if (result.full) cache.commands = result.full.slice(0, TERMINAL_COMMAND_HISTORY_LIST_MAX);
    else if (result.changed) this.moveToFront(cache, result.changed);
    cache.revision = result.revision;
  }

  /** A command seen run in this window, shown at once if the shared rules accept it. */
  prepend(scopeKey: string | undefined, command: string): void {
    if (!scopeKey || !isEligibleTerminalCommand(command)) return;
    this.moveToFront(this.cache(scopeKey), [command]);
  }

  /** The rest of the newest command that starts with `line` (case-sensitive), or null. */
  match(scopeKey: string | undefined, line: string): string | null {
    if (!scopeKey || line.length === 0) return null;
    for (const command of this.scopes.get(scopeKey)?.commands ?? [])
      if (command.length > line.length && command.startsWith(line))
        return command.slice(line.length);
    return null;
  }

  /** Forgets every scope (history was cleared); the next prompt lists it again in full. */
  clear(): void {
    this.scopes.clear();
  }

  private cache(scopeKey: string): ScopeCache {
    let cache = this.scopes.get(scopeKey);
    if (!cache) this.scopes.set(scopeKey, (cache = { revision: undefined, commands: [] }));
    return cache;
  }

  private moveToFront(cache: ScopeCache, newestFirst: readonly string[]): void {
    const front = new Set(newestFirst);
    cache.commands = [...front, ...cache.commands.filter((command) => !front.has(command))].slice(
      0,
      TERMINAL_COMMAND_HISTORY_LIST_MAX,
    );
  }
}

/** One cache per window. */
export const terminalSuggestionHistory = new TerminalSuggestionHistory();
