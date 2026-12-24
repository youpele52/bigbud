/**
 * AI command suggestions for one terminal: when history has no match and the user pauses, one
 * model request for the rest of the current line. History always wins, the result is shown only
 * for exactly the line sent, and every failure is silent (history keeps working).
 */
import type { NativeApi, ProviderKind } from "@bigbud/contracts";
import {
  TERMINAL_COMMAND_AI_PROVIDERS,
  TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS,
  TERMINAL_COMMAND_MAX_CHARS,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import { isLongEnoughForAiSuggestion } from "@bigbud/shared/terminalCommandHistory";
import { redactTerminalCommand } from "@bigbud/shared/terminalCommandRedaction";
import { randomUUID } from "../../lib/utils";
import { isPrintableText } from "./TerminalSuggestion.keys";

/** Input quiet before a request: AI is an after-a-pause layer, never per keystroke. */
export const SUGGESTION_AI_PAUSE_MS = 300;
/** At most one dispatch per terminal in this window. */
export const SUGGESTION_AI_SPACING_MS = 1000;
/** Suggestions kept per terminal, keyed by the line they complete. */
export const SUGGESTION_AI_CACHE_SIZE = 16;

type SuggestionAiCall = NonNullable<NativeApi["terminal"]["commandSuggestionAi"]>;

/** Providers whose text generation is used for terminal suggestions (others leave sessions behind). */
export function isTerminalCommandAiProvider(provider: ProviderKind | null | undefined): boolean {
  return (
    provider != null && (TERMINAL_COMMAND_AI_PROVIDERS as ReadonlyArray<string>).includes(provider)
  );
}

/** AI suggestions are on and the chosen model's provider is served. */
export function isTerminalCommandAiEnabled(settings: {
  readonly terminalCommandAiSuggestions: boolean;
  readonly textGenerationProvider: ProviderKind | null;
}): boolean {
  return (
    settings.terminalCommandAiSuggestions &&
    isTerminalCommandAiProvider(settings.textGenerationProvider)
  );
}

/** Worth a request: enough typed, within the limit, and nothing redaction would change. */
export function isAiSuggestionLine(line: string): boolean {
  if (line.length > TERMINAL_COMMAND_MAX_CHARS) return false;
  if (!isLongEnoughForAiSuggestion(line)) return false;
  // The model could not extend a redacted line, so the request would be wasted.
  return redactTerminalCommand(line) === line;
}

function isShownSuffix(suffix: string | null): suffix is string {
  return (
    suffix !== null &&
    suffix.length > 0 &&
    suffix.length <= TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS &&
    isPrintableText(suffix)
  );
}

export interface TerminalSuggestionAiOptions {
  readonly threadId: string;
  readonly terminalId: string;
  /** The connected RPC, if any. */
  readonly request: () => SuggestionAiCall | undefined;
  /** The current echoed line, checked again when a result arrives. */
  readonly currentLine: () => string | null;
  /** The pause ended or a request settled: evaluate the ghost again. */
  readonly changed: () => void;
  readonly now: () => number;
}

export class TerminalSuggestionAi {
  private on = false;
  private model = "";
  private readonly cache = new Map<string, string>();
  private pending: { readonly line: string; readonly abort: AbortController } | null = null;
  /** The last line a request finished for, so repaints never ask again until the next key. */
  private settled: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastInputAt = Number.NEGATIVE_INFINITY;
  private lastDispatchAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: TerminalSuggestionAiOptions) {}

  get enabled(): boolean {
    return this.on;
  }

  /**
   * The setting is on and the chosen model's provider is served. A different `model` key empties
   * the cache, so another model's suggestions never show.
   */
  setEnabled(enabled: boolean, model = ""): void {
    if (enabled === this.on && model === this.model) return;
    this.on = enabled;
    this.model = model;
    this.cache.clear();
    this.settled = null;
    this.cancel();
  }

  /**
   * The suffix to show: history's when it has one, otherwise the AI's for exactly `line`
   * (null when the line may not be shown). Requests one after the pause when none is known.
   */
  resolve(line: string | null, fromHistory: string | null): string | null {
    // Unreadable for now (the quiet window, a repaint, guesses pending): a request in flight
    // stays, and its result is checked against the current line when it arrives. Keys, resets,
    // the setting and a different readable line are what cancel it.
    if (line === null) return fromHistory;
    if (fromHistory !== null || !this.on || !isAiSuggestionLine(line)) {
      this.cancel();
      return fromHistory;
    }
    const cached = this.cache.get(line);
    if (cached !== undefined) {
      this.remember(line, cached);
      return cached;
    }
    if (this.pending?.line === line || this.settled === line) return null;
    this.cancel();
    const at = this.options.now();
    const due = Math.max(
      this.lastInputAt + SUGGESTION_AI_PAUSE_MS,
      this.lastDispatchAt + SUGGESTION_AI_SPACING_MS,
    );
    if (at < due) this.wakeAt(due - at);
    else this.dispatch(line, at);
    return null;
  }

  /** Any key: interrupts the request and restarts the pause. */
  input(): void {
    this.lastInputAt = this.options.now();
    this.settled = null;
    this.cancel();
  }

  /** Interrupts the request in flight and the pending pause. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending?.abort.abort();
    this.pending = null;
  }

  dispose(): void {
    this.cancel();
    this.cache.clear();
  }

  private wakeAt(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.options.changed();
    }, delay);
  }

  private dispatch(line: string, at: number): void {
    const call = this.options.request();
    if (!call) return;
    this.lastDispatchAt = at;
    const pending = { line, abort: new AbortController() };
    this.pending = pending;
    void this.run(call, pending);
  }

  private async run(
    call: SuggestionAiCall,
    pending: { readonly line: string; readonly abort: AbortController },
  ): Promise<void> {
    const { threadId, terminalId } = this.options;
    let suffix: string | null = null;
    try {
      const input = { threadId, terminalId, line: pending.line, requestId: randomUUID() };
      ({ suffix } = await call(input, { signal: pending.abort.signal }));
    } catch {
      // Silent: no suggestion, history only.
    }
    // Interrupted or replaced: a newer key or request owns the pane.
    if (this.pending !== pending) return;
    this.pending = null;
    this.settled = pending.line;
    try {
      if (isShownSuffix(suffix) && this.options.currentLine() === pending.line)
        this.remember(pending.line, suffix);
    } catch {
      return;
    }
    this.options.changed();
  }

  private remember(line: string, suffix: string): void {
    this.cache.delete(line);
    this.cache.set(line, suffix);
    if (this.cache.size <= SUGGESTION_AI_CACHE_SIZE) return;
    const oldest = this.cache.keys().next().value;
    if (oldest !== undefined) this.cache.delete(oldest);
  }
}
