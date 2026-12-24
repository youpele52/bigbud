import { describe, expect, it } from "vitest";

import { AntigravityIcon } from "../../AntigravityIcon";
import { getProviderDescriptor, PROVIDER_OPTIONS } from "./providerDescriptors";

describe("Antigravity descriptor", () => {
  it("uses the live catalog, the agy binary setting and the official install page", () => {
    const descriptor = getProviderDescriptor("antigravity");
    expect(descriptor.label).toBe("Antigravity");
    expect(descriptor.icon).toBe(AntigravityIcon);
    expect(descriptor.catalogAuthoritative).toBe(true);
    expect(descriptor.supportsSubProviderID).toBe(false);
    expect(descriptor.customModels).toBeNull();
    expect(descriptor.traitsEnabled).toBe(true);
    expect(descriptor.settings.path.kind).toBe("binary");
    expect(descriptor.settings.setupUrl).toBe("https://antigravity.google/docs/install/");
    expect(descriptor.settings.signInInstruction).toContain("agy login");
  });

  it("appears in picker options", () => {
    expect(PROVIDER_OPTIONS.find((option) => option.value === "antigravity")).toEqual({
      value: "antigravity",
      label: "Antigravity",
      available: true,
    });
  });
});
