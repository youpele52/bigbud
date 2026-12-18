import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { CUA_DRIVER_REQUIRED_TOOLS } from "@bigbud/shared/cua-driver/policy";

import { makeCuaDriver } from "./CuaDriver.ts";
import { installFakeCuaDriver } from "./CuaDriver.fake.testSupport.ts";

async function withFakeDriver(
  environment: Record<string, string>,
  run: (driver: ReturnType<typeof makeCuaDriver>, calls: () => string[]) => Promise<void>,
): Promise<void> {
  const fake = installFakeCuaDriver("unused");
  Object.assign(process.env, environment);
  const driver = makeCuaDriver();
  try {
    await run(driver, fake.calls);
  } finally {
    await Effect.runPromise(driver.dispose);
    fake.restore();
  }
}

describe("server CuaDriver release profile", () => {
  it("keeps the legacy v1 tool set when the desktop names no profile", async () => {
    await withFakeDriver({}, async (driver) => {
      expect([...(driver.allowedTools ?? [])]).toEqual([...CUA_DRIVER_REQUIRED_TOOLS]);
      await expect(Effect.runPromise(driver.callTool("list_apps", {}))).resolves.toMatchObject({
        content: [{ type: "text", text: "ok" }],
      });
    });
  });

  it("allows only the candidate policy's tools for a verified 0.76.3 runtime", async () => {
    await withFakeDriver({ BIGBUD_CUA_RELEASE_PROFILE: "0.76.3" }, async (driver) => {
      const allowed = driver.allowedTools ?? new Set<string>();
      expect(allowed.has("get_session_state")).toBe(false);
      expect(allowed.has("get_accessibility_tree")).toBe(false);
      expect(allowed.size).toBe(15);
    });
  });

  it("validates a candidate handshake strictly even without the forced flag", async () => {
    await withFakeDriver({ BIGBUD_CUA_RELEASE_PROFILE: "0.76.3" }, async (driver, calls) => {
      await expect(Effect.runPromise(driver.callTool("list_apps", {}))).rejects.toThrow(
        "unsupported MCP protocol",
      );
      expect(calls()).toEqual([]);
    });
  });

  it("fails closed on an unrecognised profile without starting the driver", async () => {
    await withFakeDriver({ BIGBUD_CUA_RELEASE_PROFILE: "0.99.0" }, async (driver, calls) => {
      expect(driver.allowedTools?.size).toBe(0);
      await expect(Effect.runPromise(driver.callTool("list_apps", {}))).rejects.toThrow(
        'Computer Use runtime profile "0.99.0" is not supported.',
      );
      expect(calls()).toEqual([]);
    });
  });

  it("fails closed when a desktop-managed launch carries no verified daemon", async () => {
    // The desktop marks every backend it launches; with its daemon down the env names no
    // endpoint, and the server must not fall back to a bare `cua-driver mcp` from PATH.
    await withFakeDriver({ BIGBUD_CUA_DESKTOP_MANAGED: "1" }, async (driver, calls) => {
      expect(driver.allowedTools?.size).toBe(0);
      await expect(Effect.runPromise(driver.callTool("list_apps", {}))).rejects.toThrow(
        "desktop runtime is not running",
      );
      expect(calls()).toEqual([]);
    });
  });
});
