import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useTerminalLayout } from "../chat/view/chat-view/terminalLayout.hooks";
import { useTerminalStateStore } from "../../stores/terminal/terminal.store";
import {
  makeStartedTerminalEvent,
  resetTerminalStore,
  THREAD_ID,
} from "../../stores/terminal/terminal.store.test.helpers";
import { navigateToTerminalFinished } from "../../notifications/terminalFinished.navigation";

function LayoutFixture() {
  const open = useTerminalStateStore(
    (state) => state.terminalStateByThreadId[THREAD_ID]?.terminalOpen ?? false,
  );
  const layout = useTerminalLayout({
    activeThreadId: THREAD_ID,
    terminalOpen: open,
    setTerminalOpen: (value) => useTerminalStateStore.getState().setTerminalOpen(THREAD_ID, value),
    toggleTerminalVisibility: () => undefined,
  });
  return (
    <>
      <button onClick={() => layout.selectLayout("chat-only")}>Minimize fixture</button>
      <button
        onClick={() =>
          void navigateToTerminalFinished({
            threadId: THREAD_ID,
            target: { terminalId: "source", runtimeGeneration: "fixture-generation" },
            navigate: async () => undefined,
            readState: useTerminalStateStore.getState,
          })
        }
      >
        View fixture
      </button>
      {open && layout.terminalPresentation !== "hidden" && <div>Source pane visible</div>}
    </>
  );
}

it("reveals the live source pane after chat-only minimization", async () => {
  resetTerminalStore();
  const event = makeStartedTerminalEvent("source");
  if (event.type !== "started") throw new Error("Expected a started fixture");
  const store = useTerminalStateStore.getState();
  store.applyTerminalEvent({
    ...event,
    snapshot: { ...event.snapshot, runtimeGeneration: "fixture-generation" },
  });
  store.setTerminalOpen(THREAD_ID, true);
  const screen = await render(<LayoutFixture />);
  try {
    await expect.element(page.getByText("Source pane visible")).toBeVisible();
    await page.getByRole("button", { name: "Minimize fixture" }).click();
    await expect.element(page.getByText("Source pane visible")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "View fixture" }).click();
    await expect.element(page.getByText("Source pane visible")).toBeVisible();
    expect(
      useTerminalStateStore.getState().terminalStateByThreadId[THREAD_ID]?.activeTerminalId,
    ).toBe("source");
  } finally {
    await screen.unmount();
    resetTerminalStore();
  }
});
