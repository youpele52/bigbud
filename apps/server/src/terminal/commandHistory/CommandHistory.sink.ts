import * as Effect from "effect/Effect";
import type { TerminalCommandHistorySink } from "../Layers/Manager.workSignals.ts";
import type { CommandHistoryShape } from "./CommandHistory.ts";

/**
 * Records commands from tagged shell markers. Records nothing while history suggestions are
 * off; a failure is logged without the command and never affects terminal output.
 */
export const makeCommandHistorySink = (
  history: Pick<CommandHistoryShape, "enabled" | "record">,
): TerminalCommandHistorySink => ({
  record: (session, command, cwd) =>
    history.enabled()
      ? history
          .record({ scope: session.executionTargetId, command, cwd, source: "shell-integration" })
          .pipe(
            Effect.asVoid,
            Effect.catch((error) =>
              Effect.logWarning("terminal command history record failed", {
                operation: error.operation,
              }),
            ),
          )
      : Effect.void,
});
