import type { TerminalRecoveryReplacement } from "@bigbud/contracts/workspace/terminal.ts";

/** Explains why this pane is distinct from the still-preserved original terminal. */
export function TerminalRecoveryReplacementNotice({
  replacement,
}: {
  readonly replacement: TerminalRecoveryReplacement;
}) {
  return (
    <section
      role="status"
      className="border-b border-border px-3 py-1.5 text-xs text-amber-600"
      data-testid="terminal-recovery-replacement-notice"
      data-original-terminal-id={replacement.originalTerminalId}
    >
      Reattachment was unsafe. A fresh shell is open here; the original terminal was left untouched
      and may still be running.
    </section>
  );
}
