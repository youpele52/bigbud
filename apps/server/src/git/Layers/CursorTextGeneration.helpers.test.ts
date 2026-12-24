import { AcpTransportError } from "effect-acp/errors";
import { describe, expect, it } from "vitest";

import { ACP_AUTHENTICATE_TIMEOUT_DETAIL } from "../../provider/acp/AcpSessionRuntime.start.ts";
import { GROK_BUILD_SIGN_IN_DETAIL } from "../../provider/Layers/Cursor/Adapter.startSession.errors.ts";
import { mapCursorTextGenerationError } from "./CursorTextGeneration.helpers.ts";

describe("mapCursorTextGenerationError", () => {
  it("tells a signed-out Grok Build user how to sign in", () => {
    const cause = new AcpTransportError({
      detail: ACP_AUTHENTICATE_TIMEOUT_DETAIL,
      cause: undefined,
    });
    expect(mapCursorTextGenerationError("generateCommitMessage", "Failed.", cause).detail).toBe(
      GROK_BUILD_SIGN_IN_DETAIL,
    );
  });

  it("keeps the given detail for other failures", () => {
    const cause = new AcpTransportError({ detail: "closed", cause: undefined });
    expect(mapCursorTextGenerationError("generateCommitMessage", "Failed.", cause).detail).toBe(
      "Failed.",
    );
  });
});
