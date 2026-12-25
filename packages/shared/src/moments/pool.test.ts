import { describe, expect, it } from "vitest";

import { loadBundledMoments } from "./bundled";
import { resolveMomentsPool } from "./pool";
import { testMoment } from "./moments.test.helpers";

const feed = (moments: ReturnType<typeof testMoment>[], retiredIds: string[] = []) => ({
  schemaVersion: 1,
  generatedAt: "2027-01-01T00:00:00Z",
  moments,
  retiredIds,
});

describe("resolveMomentsPool", () => {
  const bundled = [testMoment("a"), testMoment("b"), testMoment("c")];

  it("is the built-in moments without a feed", () => {
    expect(resolveMomentsPool(bundled, null).map((moment) => moment.id)).toEqual(["a", "b", "c"]);
  });

  it("drops retired ids, lets feed moments replace built-in ones and appends the rest", () => {
    const remoteB = testMoment("b", { message: { title: "Remote" } });
    const pool = resolveMomentsPool(bundled, feed([remoteB, testMoment("d")], ["a"]));
    expect(pool.map((moment) => moment.id)).toEqual(["c", "b", "d"]);
    expect(pool.find((moment) => moment.id === "b")?.message.title).toBe("Remote");
  });

  it("replaces the remote part wholesale, so a removed feed moment is gone", () => {
    expect(resolveMomentsPool(bundled, feed([testMoment("d")])).map((m) => m.id)).toContain("d");
    expect(resolveMomentsPool(bundled, feed([])).map((m) => m.id)).toEqual(["a", "b", "c"]);
  });
});

describe("loadBundledMoments", () => {
  it("loads the generated built-in moments, including New Year 2027 with an end date", () => {
    const { moments, validation } = loadBundledMoments();
    expect(validation.ok).toBe(true);
    const newYear = moments.find((moment) => moment.id === "new-year-2027");
    expect(newYear?.window.to).toBeDefined();
  });

  it("yields no moments for an invalid file", () => {
    const { moments, validation } = loadBundledMoments({ schemaVersion: 2 });
    expect(moments).toEqual([]);
    expect(validation.ok).toBe(false);
  });
});
