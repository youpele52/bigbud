import { describe, expect, it } from "vitest";

import { transferError } from "./transferErrors.ts";

describe("transfer error copy", () => {
  it("keeps insufficient-space failures non-retryable and explicit", () => {
    expect(
      transferError("INSUFFICIENT_SPACE", { workspace: "api (devbox)", needed: "2 GiB" }),
    ).toEqual({
      code: "INSUFFICIENT_SPACE",
      message:
        "api (devbox) doesn't have enough free space for this transfer (2 GiB needed). Nothing was copied.",
      retryable: false,
    });
  });

  it("offers the Direct SSH size remedy and supports typed retryability", () => {
    expect(
      transferError(
        "DIRECT_SSH_TOO_LARGE",
        { workspace: "api (devbox)", file: "archive.bin" },
        true,
      ),
    ).toEqual({
      code: "DIRECT_SSH_TOO_LARGE",
      message:
        "archive.bin is larger than 256 MiB. Install the bigbud agent on api (devbox) to copy files of any size.",
      retryable: true,
    });
  });
});
