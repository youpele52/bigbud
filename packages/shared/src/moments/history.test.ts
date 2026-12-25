import { describe, expect, it } from "vitest";

import {
  createMomentHistory,
  DEFAULT_MOMENT_HISTORY_KEY,
  type MomentHistoryStorage,
} from "./history";

function memoryStorage(initial: Record<string, string> = {}): MomentHistoryStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("moment history", () => {
  it("records the last-shown id per storage key", () => {
    const storage = memoryStorage();
    const desktop = createMomentHistory(storage);
    const remote = createMomentHistory(storage, "bigbud:moments:v1:example.test");
    desktop.recordShown("a");
    desktop.recordShown("b");
    expect(createMomentHistory(storage).lastShownId()).toBe("b");
    expect(remote.lastShownId()).toBeUndefined();
    expect(Object.keys(storage.data)).toEqual([DEFAULT_MOMENT_HISTORY_KEY]);
  });

  it("reads the last-shown id from records written with older fields", () => {
    const storage = memoryStorage({
      [DEFAULT_MOMENT_HISTORY_KEY]: JSON.stringify({ dismissed: ["a"], lastShownId: "b" }),
    });
    expect(createMomentHistory(storage).lastShownId()).toBe("b");
  });

  it("treats corrupt or failing storage as an empty history", () => {
    const corrupt = createMomentHistory(memoryStorage({ [DEFAULT_MOMENT_HISTORY_KEY]: "{oops" }));
    expect(corrupt.lastShownId()).toBeUndefined();
    const failing = createMomentHistory({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => failing.recordShown("a")).not.toThrow();
    expect(failing.lastShownId()).toBeUndefined();
  });
});
