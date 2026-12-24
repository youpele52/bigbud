import { afterEach, describe, expect, it, vi } from "vitest";

// Simulate a pin flip without changing the real pin. Before the decoupling
// (lean upgrade M1) the 0.38.0 pin selected the dormant v2 profile and
// stopped the daemon; the 0.76.3 candidate must not change selection either.
afterEach(() => {
  vi.doUnmock("../cua-driver/release.ts");
  vi.resetModules();
});

describe.each(["0.38.0", "0.76.3"] as const)("contract profile under a %s pin", (pin) => {
  it("stays legacy and keeps the supervised gate closed", async () => {
    vi.resetModules();
    vi.doMock("../cua-driver/release.ts", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../cua-driver/release.ts")>()),
      CUA_DRIVER_VERSION: pin,
    }));

    const { CUA_DRIVER_VERSION } = await import("../cua-driver/release.ts");
    const {
      COMPUTER_USE_SUPERVISED_DEV_ENV,
      resolveSupervisedExecutionGate,
      selectedComputerUseContractProfile,
    } = await import("./selection.ts");

    expect(CUA_DRIVER_VERSION).toBe(pin);
    expect(selectedComputerUseContractProfile).toBe("legacy");
    for (const development of [true, false]) {
      expect(
        resolveSupervisedExecutionGate({
          profile: selectedComputerUseContractProfile,
          platform: "darwin",
          arch: "arm64",
          development,
          env: { [COMPUTER_USE_SUPERVISED_DEV_ENV]: "1" },
        }),
      ).toEqual({ open: false, reason: "legacy-profile" });
    }
  });
});
