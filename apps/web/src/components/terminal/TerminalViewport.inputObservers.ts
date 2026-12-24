/**
 * Everything that observes the view's input path: predictive typing and command suggestions.
 * Both only observe; the suggestion may also take → or Tab while its ghost is visible.
 */
import type { TerminalPrediction } from "./TerminalPrediction";
import type { TerminalSuggestion, TerminalSuggestionConnection } from "./TerminalSuggestion";

export interface TerminalInputObservers {
  /** Input already admitted to the write queue. */
  input(data: string): void;
  /** Input that bypasses `input`, such as a deferred paste. */
  interrupt(): void;
  /** The screen or the delivery path changed. */
  reset(): void;
  /** True when the key was used (accepted a suggestion) and must not reach the shell. */
  tryAccept(event: KeyboardEvent): boolean;
  /** Gives the observers the view's API and ordered input path; returns a disposer. */
  connect(connection: TerminalSuggestionConnection): () => void;
}

export function composeInputObservers(
  prediction: Pick<TerminalPrediction, "input" | "interrupt" | "reset">,
  suggestion: Pick<TerminalSuggestion, "input" | "interrupt" | "reset" | "tryAccept" | "connect">,
): TerminalInputObservers {
  return {
    input(data) {
      prediction.input(data);
      suggestion.input(data);
    },
    interrupt() {
      prediction.interrupt();
      suggestion.interrupt();
    },
    reset() {
      prediction.reset();
      suggestion.reset();
    },
    tryAccept: (event) => suggestion.tryAccept(event),
    connect: (connection) => suggestion.connect(connection),
  };
}
