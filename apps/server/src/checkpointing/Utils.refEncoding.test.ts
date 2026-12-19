import { ThreadId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { checkpointRefForThreadTurn, pathCheckpointRefForThreadPath } from "./Utils.ts";

// Checkpoint refs persist in git, so the unpadded base64url segments must stay byte-identical
// across Effect upgrades (Encoding.encodeBase64Url -> Base64Url.encode in Effect 4.2).
describe("checkpoint ref encoding", () => {
  it("keeps the existing thread segment for turn refs", () => {
    expect(checkpointRefForThreadTurn(ThreadId.make("thread"), 1)).toBe(
      "refs/bigbud/checkpoints/dGhyZWFk/turn/1",
    );
  });

  it("drops padding for one- and two-byte remainders", () => {
    expect(checkpointRefForThreadTurn(ThreadId.make("a"), 2)).toBe(
      "refs/bigbud/checkpoints/YQ/turn/2",
    );
    expect(checkpointRefForThreadTurn(ThreadId.make("ab"), 3)).toBe(
      "refs/bigbud/checkpoints/YWI/turn/3",
    );
  });

  it("uses the URL-safe alphabet and UTF-8 bytes for path refs", () => {
    expect(pathCheckpointRefForThreadPath(ThreadId.make("~~~?"), "thread/ä")).toBe(
      "refs/bigbud/path-checkpoints/fn5-Pw/dGhyZWFkL8Ok",
    );
  });
});
