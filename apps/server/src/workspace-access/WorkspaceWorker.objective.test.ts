import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { withDormantThreads } from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { db, fixture, input } from "./WorkspaceWorker.test.helpers.ts";

afterEach(() => vi.restoreAllMocks());
it.each([
  [
    "create a thread in Target to fix main.ts to correct spelling",
    "fix main.ts to correct spelling",
  ],
  [
    "create a thread to edit main.ts in Target to replace red with blue",
    "edit main.ts in Target to replace red with blue",
  ],
  ["create a thread in Target to review main.ts and explain it", "review main.ts and explain it"],
])(
  "routes the complete validated assignment from admission to the private user turn: %s",
  async (text, objective) => {
    await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { coordinate, start, send, sql } = yield* fixture;
          expect((yield* coordinate(input(text)))?.notice).toContain("verified report");
          expect(send).toHaveBeenCalledOnce();
          expect(send.mock.calls[0]?.[0].input).toContain(
            JSON.stringify({ destinationId: "target", objective }),
          );
          expect(start.mock.calls[0]?.[0].developerInstructions).not.toContain(objective);
          expect(JSON.stringify(yield* sql`SELECT * FROM thread_assignment_slots`)).not.toContain(
            objective,
          );
        }).pipe(Effect.provideService(OrchestrationEngineService, engine), Effect.provide(db)),
      );
    });
  },
);
it("asks for clarification instead of dropping an unsupported objective or launching a worker", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { coordinate, start, sql } = yield* fixture;
      for (const detail of [
        "to upload the results",
        "to correct spelling and delete backups",
        "to fix errors if needed",
        "to fix ../other.ts",
        "and publish it",
      ]) {
        const result = yield* coordinate(
          input(`create a thread in Target to edit main.ts ${detail}`),
        );
        expect(result?.notice).toContain("Ask for the exact existing file");
        expect(result?.turn).toBeNull();
      }
      expect(start).not.toHaveBeenCalled();
      expect(yield* sql`SELECT * FROM thread_assignment_slots`).toHaveLength(0);
    }).pipe(Effect.provide(db)),
  );
});
