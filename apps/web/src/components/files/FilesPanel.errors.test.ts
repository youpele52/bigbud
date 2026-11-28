import { describe, expect, it } from "vitest";

import { presentFilesErrorMessage } from "./FilesPanel.errors";

describe("Files panel server errors", () => {
  it("names the SSH host where value-free server text says this SSH host", () => {
    expect(
      presentFilesErrorMessage(
        "The file on this SSH host could not be read.",
        "ssh:host=box&user=me&transport=direct-ssh",
      ),
    ).toBe("The file on me@box could not be read.");
    expect(
      presentFilesErrorMessage("This SSH host refused the save.", "ssh:host=box&user=me"),
    ).toBe("me@box refused the save.");
  });

  it("leaves local and non-SSH messages unchanged", () => {
    const message = "  Workspace file changed since it was read.";
    expect(presentFilesErrorMessage(message, undefined)).toBe(message);
    expect(presentFilesErrorMessage(message, "wsl:Ubuntu")).toBe(message);
  });
});
