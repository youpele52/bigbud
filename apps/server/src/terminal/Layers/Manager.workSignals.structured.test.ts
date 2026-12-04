import { TERMINAL_AGENT_DONE_MARKER } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";

import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { makeTerminalWorkSignals } from "./Manager.workSignals.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

it("drops identity-free agent markers while a structured launch owns the pane", async () => {
  const finished: TerminalFinishedCandidate[] = [];
  let structured = true;
  const signals = makeTerminalWorkSignals(
    {
      submit: () => Effect.void,
      finished: (_thread, _pane, item) => Effect.sync(() => void finished.push(item)),
    },
    () => 1_000,
    () => structured,
  );
  const session = { threadId: "t", terminalId: "p", runtimeEpoch: 1 } as TerminalSessionState;
  const emit = (data: string) => {
    const effect = signals.output(session, data);
    return effect ? Effect.runPromise(effect) : Promise.resolve();
  };

  await emit(TERMINAL_AGENT_DONE_MARKER);
  assert.lengthOf(finished, 0);
  structured = false;
  await emit(TERMINAL_AGENT_DONE_MARKER);
  assert.deepStrictEqual(
    finished.map((item) => item.source),
    ["agent-hook"],
  );
});
