/**
 * One view's link to the window-wide history cache: the scope it lists, one list request at a
 * time (a prompt during a request lists again after it), and commands recorded from the screen.
 */
import type { NativeApi } from "@bigbud/contracts";
import { terminalSuggestionHistory } from "./TerminalSuggestion.history";

type TerminalApi = NativeApi["terminal"];

export interface SuggestionHistorySyncOptions {
  readonly threadId: string;
  readonly terminalId: string;
  readonly api: () => TerminalApi | undefined;
  /** "Command suggestions from history" is on. */
  readonly enabled: () => boolean;
  readonly generation: () => string | undefined;
  /** A list arrived: paint again (inside the view's failure guard). */
  readonly listed: () => void;
  readonly disposed: () => boolean;
}

export class SuggestionHistorySync {
  private readonly history = terminalSuggestionHistory;
  private scopeKey: string | undefined;
  private listing = false;
  private listAgain = false;

  constructor(private readonly options: SuggestionHistorySyncOptions) {}

  /** The rest of the newest matching command in this view's scope, or null. */
  match(line: string): string | null {
    return this.history.match(this.scopeKey, line);
  }

  /** A command the shell reported starting: shown at once, the server records its own copy. */
  prepend(command: string): void {
    this.history.prepend(this.scopeKey, command);
  }

  /** Lists the scope's history (incrementally after the first list). */
  fetch(): void {
    const list = this.options.api()?.commandHistoryList;
    if (!list || !this.options.enabled()) return;
    if (this.listing) {
      this.listAgain = true;
      return;
    }
    this.listing = true;
    const { threadId, terminalId } = this.options;
    const knownRevision = this.history.revision(this.scopeKey);
    void list({ threadId, terminalId, ...(knownRevision ? { knownRevision } : {}) })
      .then((result) => {
        if (this.options.disposed()) return;
        this.history.apply(result);
        this.scopeKey = result.scopeKey;
        this.options.listed();
      })
      .catch(() => undefined)
      .finally(() => {
        this.listing = false;
        if (this.listAgain && !this.options.disposed()) {
          this.listAgain = false;
          this.fetch();
        }
      });
  }

  /** A command captured from the screen (screen mode): shown at once and sent to the server. */
  record(command: string): void {
    this.prepend(command);
    const call = this.options.api()?.commandHistoryRecord;
    if (!call) return;
    const { threadId, terminalId } = this.options;
    const generation = this.options.generation();
    void call({
      threadId,
      terminalId,
      command,
      ...(generation ? { expectedGeneration: generation } : {}),
    }).catch(() => undefined);
  }
}
