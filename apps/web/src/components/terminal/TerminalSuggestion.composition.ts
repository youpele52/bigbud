/**
 * IME composition on the terminal's input textarea. No ghost is shown while a composition is
 * open: the candidate text sits where the ghost would be drawn.
 */

/** Calls `onChange` when a composition starts and ends; returns a disposer. */
export function watchSuggestionComposition(
  textarea: HTMLTextAreaElement | undefined,
  onChange: (composing: boolean) => void,
): () => void {
  if (!textarea) return () => undefined;
  const start = () => onChange(true);
  const end = () => onChange(false);
  textarea.addEventListener("compositionstart", start);
  textarea.addEventListener("compositionend", end);
  return () => {
    textarea.removeEventListener("compositionstart", start);
    textarea.removeEventListener("compositionend", end);
  };
}
