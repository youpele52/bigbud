import { randomUUID } from "node:crypto";
import {
  TERMINAL_COMMAND_HISTORY_DELTA_RING,
  TERMINAL_COMMAND_HISTORY_LIST_MAX,
  TERMINAL_COMMAND_HISTORY_LIST_MAX_BYTES,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";

interface ScopeRevisions {
  n: number;
  /** The last upserts, oldest first, each with the counter value it produced. */
  readonly ring: Array<{ readonly command: string; readonly n: number }>;
}

/**
 * In-memory revisions `"<generation>:<n>"`. The generation is random per server start and is
 * replaced on clear and on a change of the history setting, which empties every ring and makes
 * every client take a full list.
 */
export function makeCommandHistoryRevisions(ringSize = TERMINAL_COMMAND_HISTORY_DELTA_RING) {
  let generation = randomUUID();
  const scopes = new Map<string, ScopeRevisions>();
  const revision = (scope: string) => `${generation}:${scopes.get(scope)?.n ?? 0}`;
  return {
    revision,
    /** Counts one upsert of `command` in `scope`. */
    upserted(scope: string, command: string) {
      let state = scopes.get(scope);
      if (!state) scopes.set(scope, (state = { n: 0, ring: [] }));
      state.n += 1;
      state.ring.push({ command, n: state.n });
      if (state.ring.length > ringSize) state.ring.shift();
    },
    restart() {
      generation = randomUUID();
      scopes.clear();
    },
    /**
     * What changed since `known`, newest first and distinct, or `undefined` when the caller must
     * take a full list (another generation, a gap in the ring, or too much to send).
     */
    changedSince(scope: string, known: string): readonly string[] | undefined {
      const separator = known.lastIndexOf(":");
      if (separator < 0 || known.slice(0, separator) !== generation) return undefined;
      const knownN = Number(known.slice(separator + 1));
      const state = scopes.get(scope);
      const currentN = state?.n ?? 0;
      if (!Number.isSafeInteger(knownN) || knownN < 0 || knownN > currentN) return undefined;
      if (knownN === currentN) return [];
      const oldest = state?.ring[0]?.n;
      if (!state || oldest === undefined || oldest > knownN + 1) return undefined;
      return newestDistinct(state.ring.filter((entry) => entry.n > knownN).map((e) => e.command));
    },
    get generation() {
      return generation;
    },
  };
}

export type CommandHistoryRevisions = ReturnType<typeof makeCommandHistoryRevisions>;

/** Newest first, distinct, within the list's count and byte limits; `undefined` if over. */
function newestDistinct(oldestFirst: readonly string[]): readonly string[] | undefined {
  const seen = new Set<string>();
  for (let index = oldestFirst.length - 1; index >= 0; index -= 1) seen.add(oldestFirst[index]!);
  const commands = [...seen];
  return commands.length <= TERMINAL_COMMAND_HISTORY_LIST_MAX &&
    utf8Bytes(commands) <= TERMINAL_COMMAND_HISTORY_LIST_MAX_BYTES
    ? commands
    : undefined;
}

export const utf8Bytes = (commands: readonly string[]) =>
  commands.reduce((total, command) => total + Buffer.byteLength(command, "utf8"), 0);

/** The newest commands that fit the list's byte limit. */
export function withinListBytes(newestFirst: readonly string[]): readonly string[] {
  let bytes = 0;
  const kept: string[] = [];
  for (const command of newestFirst) {
    bytes += Buffer.byteLength(command, "utf8");
    if (bytes > TERMINAL_COMMAND_HISTORY_LIST_MAX_BYTES) break;
    kept.push(command);
  }
  return kept;
}
