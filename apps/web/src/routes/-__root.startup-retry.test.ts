import { describe, expect, it, vi } from "vitest";
import { runStartupRestoration } from "./-__root.startup-retry";

describe("startup retry", () => {
  it.each(["unavailable", "rejected"] as const)("reports a current %s failure", async (result) => {
    const onFailure = vi.fn();
    await runStartupRestoration({
      start: () =>
        result === "unavailable"
          ? Promise.resolve("unavailable")
          : Promise.reject(new Error("offline")),
      isCurrent: () => true,
      onFailure,
    });
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it.each(["unavailable", "rejected"] as const)(
    "suppresses a superseded %s failure",
    async (result) => {
      let current = true;
      let finish!: () => void;
      const pending = new Promise<"unavailable">((resolve, reject) => {
        finish = () =>
          result === "unavailable" ? resolve("unavailable") : reject(new Error("offline"));
      });
      const onFailure = vi.fn();
      const operation = runStartupRestoration({
        start: () => pending,
        isCurrent: () => current,
        onFailure,
      });
      current = false;
      finish();
      await operation;
      expect(onFailure).not.toHaveBeenCalled();
    },
  );
});
