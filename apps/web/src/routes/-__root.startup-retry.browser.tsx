import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { isStartupRetryCurrent, StartupRetryNotice } from "./-__root.startup-retry";

afterEach(() => vi.useRealTimers());

it("keeps retry visible beyond toast duration and hides it after navigation", async () => {
  const retry = vi.fn();
  const failure = { pathname: "/", revision: 0, runId: 1, retry };
  const view = await render(<StartupRetryNotice failure={failure} />);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Unable to load chats");
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Retry");
  vi.useRealTimers();
  await view.rerender(
    <StartupRetryNotice failure={isStartupRetryCurrent(failure, "/", 2, 1) ? failure : null} />,
  );
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await view.unmount();
});
