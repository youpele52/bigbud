import { expect, it } from "vitest";

import {
  AGENT_STATUS_MAX_LEASES,
  makeAgentStatusThrottle,
} from "./sshOwnerPickerProof.client.session.agentStatus.ts";

/** Review finding: an entry per lease was only removed on an explicit close, so it grew. */
it("skips a busy lease's poll for at most the window, and forgets ended or excess leases", () => {
  let time = 0;
  const throttle = makeAgentStatusThrottle(10_000, () => time);
  expect(throttle.skip("a", true)).toBe(true);
  time = 10_000;
  expect(throttle.skip("a", true)).toBe(false);
  expect(throttle.skip("a", false)).toBe(false);
  throttle.forget("a");
  expect(throttle.size()).toBe(0);
  for (let index = 0; index < AGENT_STATUS_MAX_LEASES + 50; index += 1)
    throttle.skip(`lease-${index}`, false);
  expect(throttle.size()).toBe(AGENT_STATUS_MAX_LEASES);
});
