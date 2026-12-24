import * as Effect from "effect/Effect";
import type { TerminalCommandContext, TerminalSessionLookupError } from "../Services/Manager.ts";
import { terminalSurfaceKind } from "./Manager.surfaceKind.ts";
import type { TerminalSessionState } from "./Manager.types.ts";
import type { TerminalWorkSignals } from "./Manager.workSignals.ts";

/** What command suggestions may know about one live pane; never output or input. */
export function makeTerminalCommandContext(
  requireSession: (
    threadId: string,
    terminalId: string,
  ) => Effect.Effect<TerminalSessionState, TerminalSessionLookupError>,
  workSignals: Pick<TerminalWorkSignals, "shellMarks">,
) {
  return (input: { readonly threadId: string; readonly terminalId: string }) =>
    requireSession(input.threadId, input.terminalId).pipe(
      Effect.map((session): TerminalCommandContext => {
        const marks = workSignals.shellMarks(session);
        const context: {
          -readonly [Key in keyof TerminalCommandContext]: TerminalCommandContext[Key];
        } = {
          scope: session.executionTargetId,
          generation: session.runtimeGeneration,
          marked: marks.marked,
          executionTargetKind: terminalSurfaceKind(session.executionTargetId),
        };
        if (marks.cwd) context.cwd = marks.cwd;
        if (session.shellLabel) context.shellLabel = session.shellLabel;
        return context;
      }),
    );
}
