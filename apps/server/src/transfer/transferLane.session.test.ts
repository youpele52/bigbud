import { describe, expect, it } from "vitest";
import { resolveEndpoint } from "./transferLane.session.ts";

describe("local transfer endpoint paths", () => {
  it("uses the exact granted local folder as a root receiver path", () => {
    expect(
      resolveEndpoint({ kind: "local", paths: ["/Users/test/Downloads"] }, "receiver"),
    ).toEqual({ root: "/Users/test/Downloads", relativePaths: [""] });
  });

  it("keeps local source paths relative to their common parent", () => {
    expect(
      resolveEndpoint(
        { kind: "local", paths: ["/Users/test/Downloads/a.txt", "/Users/test/Downloads/b.txt"] },
        "sender",
      ),
    ).toEqual({ root: "/Users/test/Downloads", relativePaths: ["a.txt", "b.txt"] });
  });
});
