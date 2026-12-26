import type { ModelSelection } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it } from "vitest";

import {
  FALLBACK_NOTICE_INTERVAL_MS,
  makeTextGenerationFallbackNotices,
} from "./TextGenerationFallbackNotices.ts";

const failed: ModelSelection = { provider: "codex", model: "set-model" };
const used: ModelSelection = { provider: "claudeAgent", model: "recent-model" };

it("announces a failing model once per interval and drains on claim", async () => {
  let now = 1_000;
  const notices = makeTextGenerationFallbackNotices(() => now);
  const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect);
  await run(notices.report({ failed, used }));
  await run(notices.report({ failed, used }));
  const first = await run(notices.claim);
  expect(first).toMatchObject([{ failed, used }]);
  expect(await run(notices.claim)).toEqual([]);
  now += FALLBACK_NOTICE_INTERVAL_MS;
  await run(notices.report({ failed, used }));
  expect(await run(notices.claim)).toHaveLength(1);
});

it("keeps at most ten pending notices", async () => {
  const notices = makeTextGenerationFallbackNotices(() => 0);
  for (let index = 0; index < 12; index++)
    await Effect.runPromise(notices.report({ failed: { ...failed, model: `m${index}` }, used }));
  const claimed = await Effect.runPromise(notices.claim);
  expect(claimed.map((notice) => notice.failed.model)).toEqual(
    Array.from({ length: 10 }, (_, index) => `m${index + 2}`),
  );
});
