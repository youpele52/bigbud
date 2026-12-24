import { describe, expect, it } from "vitest";

import { validateRecipe } from "../recipe.ts";
import { cursorRecipe } from "./cursor.ts";

describe("cursorRecipe (Grok Build)", () => {
  it("is a valid user-provisioned recipe named Grok Build", () => {
    expect(validateRecipe(cursorRecipe)).toEqual([]);
    expect(cursorRecipe).toMatchObject({ kind: "cursor", displayName: "Grok Build" });
  });

  it("looks for the `agent` launcher that both installers create", () => {
    expect(cursorRecipe.components[1]).toMatchObject({
      suppliedBy: "user",
      discovery: { settingsKey: "providers.cursor.binaryPath", commandNames: ["agent"] },
    });
  });

  it("points users at Grok sign-in and docs, keeping the legacy command", () => {
    expect(cursorRecipe.authReadiness.userStep).toBe("grok login (legacy Cursor CLI: agent login)");
    expect(cursorRecipe.manual.docsUrl).toBe(
      "https://docs.grok.com/build/cli/headless-scripting#acp",
    );
  });
});
