import { afterEach, expect, it } from "vitest";

import {
  resetSshConnectionStatesForTest,
  subscribeSshConnectionStates,
  type SshConnectionStateEvent,
} from "./sshConnectionStates.ts";
import { resetProductionTargetConnection } from "./sshOwnerProductionPicker.ts";
import { resetSshOwnerProductionOwnerForTest } from "./sshOwnerProductionRegistry.ts";

afterEach(() => {
  resetSshConnectionStatesForTest();
  resetSshOwnerProductionOwnerForTest();
});

/** Review finding: a manual Reconnect with no live owner did nothing visible. */
it("a manual Reconnect that cannot start settles the host on disconnected with why", async () => {
  const events: SshConnectionStateEvent[] = [];
  const stop = subscribeSshConnectionStates((event) => events.push(event));
  try {
    await expect(resetProductionTargetConnection("ssh:box", () => undefined)).rejects.toThrow();
    expect(events.at(-1)).toMatchObject({
      executionTargetId: "ssh:box",
      phase: "disconnected",
      reason: "ownerUnavailable",
    });
  } finally {
    stop();
  }
});
