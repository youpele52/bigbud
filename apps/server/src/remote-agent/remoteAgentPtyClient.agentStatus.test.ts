import { expect, it, vi } from "vitest";
import { RemoteAgentPtyAgentStatus } from "./remoteAgentPtyClient.agentStatus.ts";

it("retains only the latest pane state, never a completion edge for a late observer", () => {
  const statuses = new RemoteAgentPtyAgentStatus();
  const first = vi.fn(),
    later = vi.fn();
  const event = { launch: 1, revision: 3, state: "finished", completedTurn: 1, provider: "claude" };
  statuses.on(first);
  statuses.emit(event);
  statuses.on(later);
  expect(first).toHaveBeenCalledExactlyOnceWith(event);
  expect(later).toHaveBeenCalledExactlyOnceWith({ ...event, completedTurn: 0 });
  statuses.emit({ ...event, revision: 2 });
  statuses.emit(event);
  expect(first).toHaveBeenCalledTimes(1);
  statuses.lost();
  expect(first).toHaveBeenLastCalledWith({
    ...event,
    state: "unknown",
    revision: 4,
    completedTurn: 0,
  });
  statuses.emit({ ...event, completedTurn: 0 });
  expect(first).toHaveBeenLastCalledWith({ ...event, completedTurn: 0 });
  statuses.emit({ ...event, launch: 2, revision: 1, state: "working", completedTurn: 0 });
  statuses.emit({ ...event, revision: 99 });
  expect(first).toHaveBeenCalledTimes(4);
});
