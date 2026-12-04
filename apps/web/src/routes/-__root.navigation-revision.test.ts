import { describe, expect, it } from "vitest";
import { trackNavigationRevision } from "./-__root.navigation-revision";
import { restoreStartupContext } from "./-__root.startup-restoration";

const noop = () => {};

describe("startup navigation revision", () => {
  it("cancels restoration after navigation away and back to the launch pathname", async () => {
    const revision = { current: 0 };
    let listener = noop;
    const stop = trackNavigationRevision(revision, (notify) => {
      listener = notify;
      return () => {
        listener = noop;
      };
    });
    const launchRevision = revision.current;
    let finish!: () => void;
    let started = false;
    const restoration = restoreStartupContext({
      pathname: "/",
      bootstrapProjectId: null,
      bootstrapThreadId: null,
      persistedThreadId: null,
      bootstrap: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      validate: async () => "valid",
      clearPersistedThread: () => {},
      isCurrent: () => revision.current === launchRevision,
      navigateToThread: async () => {},
      startFreshChat: async () => {
        started = true;
      },
    });
    listener(); // away
    listener(); // back
    finish();
    await expect(restoration).resolves.toBe("cancelled");
    expect(started).toBe(false);
    stop();
  });
});
