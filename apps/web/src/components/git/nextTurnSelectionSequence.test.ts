import { describe, expect, it } from "vitest";
import { createNextTurnSelectionSequence } from "./nextTurnSelectionSequence.ts";

describe("next-turn selection ordering", () => {
  it("keeps the most recent of concurrent worktree selections", () => {
    const requests = createNextTurnSelectionSequence();
    const selected: string[] = [];
    const first = requests.begin();
    const second = requests.begin();

    if (requests.isCurrent(second)) selected.push("B");
    if (requests.isCurrent(first)) selected.push("A");

    expect(selected).toEqual(["B"]);
  });

  it("does not allow a pending selection to override an explicit clear", () => {
    const requests = createNextTurnSelectionSequence();
    const pending = requests.begin();
    requests.invalidate();
    expect(requests.isCurrent(pending)).toBe(false);
  });
});
