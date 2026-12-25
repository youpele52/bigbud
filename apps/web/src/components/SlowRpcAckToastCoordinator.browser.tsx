import "~/index.css";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useParams: () => null,
}));

import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  acknowledgeRpcRequest,
  resetRequestLatencyStateForTests,
  setSlowRpcAckThresholdMsForTests,
  trackRpcRequestSent,
} from "../rpc/requestLatencyState";
import {
  recordWsConnectionAttempt,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../rpc/wsConnectionState";
import { SlowRpcAckToastCoordinator } from "./SlowRpcAckToastCoordinator";
import { ToastProvider, toastManager } from "./ui/toast";
import { settleToastForPointer } from "./ui/toast.browser.utils";

const TITLE = "Working with chats is taking longer than usual";

afterEach(() => {
  toastManager.close();
  navigate.mockReset();
  resetRequestLatencyStateForTests();
  resetWsConnectionStateForTests();
});

const waitForSlowTracking = () => new Promise((resolve) => setTimeout(resolve, 100));

it("says what is slow and offers details only when bigbud itself may be the cause", async () => {
  recordWsConnectionAttempt("ws://localhost/ws");
  recordWsConnectionOpened();
  setSlowRpcAckThresholdMsForTests(20);
  const screen = await render(
    <AppAtomRegistryProvider>
      <ToastProvider>
        <SlowRpcAckToastCoordinator />
      </ToastProvider>
    </AppAtomRegistryProvider>,
  );
  const details = screen.getByRole("button", { name: "Connection details" });
  trackRpcRequestSent("chat", "orchestration.a");
  await expect.element(screen.getByText(TITLE)).toBeVisible();
  await expect.element(details).toBeVisible();

  // The same toast changes its wording, and drops the button, once only a git remote is slow.
  trackRpcRequestSent("git", "git.refreshStatus");
  await waitForSlowTracking();
  acknowledgeRpcRequest("chat");
  await expect
    .element(screen.getByText("Checking git status is taking longer than usual"))
    .toBeVisible();
  await expect.element(details).not.toBeInTheDocument();

  trackRpcRequestSent("chat-2", "orchestration.a");
  await expect.element(details).toBeVisible();
  await settleToastForPointer(details.element().closest<HTMLElement>('[data-slot="toast-popup"]')!);
  await details.click();
  expect(navigate).toHaveBeenCalledWith({ to: "/settings/about" });

  acknowledgeRpcRequest("git");
  acknowledgeRpcRequest("chat-2");
  await expect.element(screen.getByText(TITLE)).not.toBeInTheDocument();
});

it("closes on × and stays closed while the slow-request condition continues", async () => {
  recordWsConnectionAttempt("ws://localhost/ws");
  recordWsConnectionOpened();
  setSlowRpcAckThresholdMsForTests(20);
  const screen = await render(
    <AppAtomRegistryProvider>
      <ToastProvider>
        <SlowRpcAckToastCoordinator />
      </ToastProvider>
    </AppAtomRegistryProvider>,
  );
  trackRpcRequestSent("a", "orchestration.a");
  trackRpcRequestSent("b", "orchestration.b");
  await expect.element(screen.getByText(TITLE)).toBeVisible();

  const popup = screen
    .getByText(TITLE)
    .element()
    .closest<HTMLElement>('[data-slot="toast-popup"]')!;
  // Electron drag regions otherwise swallow clicks on cards over panel headers.
  expect(getComputedStyle(popup).getPropertyValue("-webkit-app-region")).toBe("no-drag");
  await settleToastForPointer(popup);
  await page
    .elementLocator(
      popup.querySelector<HTMLButtonElement>('button[aria-label="Close notification"]')!,
    )
    .click();
  await expect.element(screen.getByText(TITLE)).not.toBeInTheDocument();

  // The count keeps changing, then the condition clears and comes back.
  trackRpcRequestSent("c", "orchestration.c");
  acknowledgeRpcRequest("a");
  await waitForSlowTracking();
  acknowledgeRpcRequest("b");
  acknowledgeRpcRequest("c");
  trackRpcRequestSent("d", "orchestration.d");
  await waitForSlowTracking();
  expect(document.body.textContent).not.toContain(TITLE);
});
