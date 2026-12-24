/** Output agy produces while a send is prepared gets its own turn, ended before the user's. */
import { Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import { noteAcpOutOfTurnActivity } from "../../acp/AcpProviderTurns.ts";
import { makeAntigravitySendTurnEffect } from "./Adapter.sendTurn.ts";
import {
  AGY_CONFIG_OPTIONS,
  fakeAgyProvider,
  makeAgyContext,
  makeAgyRuntime,
  recordEvents,
} from "./Adapter.test.helpers.ts";

describe("Antigravity sendTurn and provider-initiated turns", () => {
  it("gives output arriving during send preparation a turn that ends first", async () => {
    const recorder = recordEvents();
    const deps = { ...recorder, provider: "antigravity" as const };
    const ctx = makeAgyContext(makeAgyRuntime());
    Object.assign(ctx, {
      acp: makeAgyRuntime({
        getConfigOptions: Effect.suspend(() => noteAcpOutOfTurnActivity(deps, ctx)).pipe(
          Effect.as(AGY_CONFIG_OPTIONS),
        ),
      }),
    });
    const result = await Effect.runPromise(
      makeAntigravitySendTurnEffect(
        {
          ...recorder,
          fileSystem: {} as never,
          attachmentsDir: "/tmp",
          requireSession: () => Effect.succeed(ctx),
          turnScope: ctx.scope,
          provider: fakeAgyProvider().provider,
        },
        { threadId: ctx.threadId, input: "and the tests?" },
      ),
    );
    await expect
      .poll(() => recorder.types().filter((type) => type === "turn.completed").length)
      .toBe(2);
    expect(recorder.events.map((event) => [event.type, event.turnId === result.turnId])).toEqual([
      ["turn.started", false],
      ["turn.completed", false],
      ["turn.started", true],
      ["turn.completed", true],
    ]);
    await Effect.runPromise(Scope.close(ctx.scope as Scope.Closeable, Exit.void));
  });
});
