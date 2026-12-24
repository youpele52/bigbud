import { afterEach, describe, expect, it, vi } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import {
  copilotCompatibility,
  resetCopilotCompatibility,
} from "../../provider/Layers/Copilot/Runtime.compatibility.ts";
import {
  probeMetadataCopilotAccount,
  type MetadataCopilotClientFactory,
} from "./ThreadMetadataGeneration.copilotIdentity.ts";

const PATH = "/metadata/runtime/copilot";
afterEach(() => resetCopilotCompatibility());

function factory(start: () => Promise<void>) {
  const close = vi.fn(async () => {});
  const create: MetadataCopilotClientFactory = async () => ({
    client: {
      start,
      getAuthStatus: async () => ({
        isAuthenticated: true,
        authType: "gh-cli",
        host: "github.com",
        login: "octocat",
      }),
      forceStop: async () => {},
    },
    invocation: { path: PATH, args: [], source: "existing" },
    close,
  });
  return { create, close };
}

describe("Copilot metadata account probe", () => {
  it("maps a protocol mismatch to the shared message and records the runtime", async () => {
    const { create, close } = factory(async () => {
      throw new Error("SDK protocol version mismatch: SDK supports versions 3-3, but server 4.");
    });
    await expect(
      probeMetadataCopilotAccount("copilot", {}, new AbortController().signal, create),
    ).rejects.toThrow(INCOMPATIBLE_COPILOT_MESSAGE);
    expect(copilotCompatibility(PATH)).toBe("incompatible");
    expect(close).toHaveBeenCalledOnce();
  });

  it("records a started runtime as compatible and returns the account fingerprint", async () => {
    const { create } = factory(async () => {});
    expect(
      await probeMetadataCopilotAccount("copilot", {}, new AbortController().signal, create),
    ).toMatch(/^[0-9a-f]{64}$/);
    expect(copilotCompatibility(PATH)).toBe("compatible");
  });
});
