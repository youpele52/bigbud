import "~/index.css";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { showRemoteExecutionFailureToast } from "../../hooks/useRemoteExecutionAccessGate.checks";
import { ToastProvider, toastManager } from "./toast";

vi.mock("@tanstack/react-router", () => ({ useParams: () => null }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));
const card = () => document.querySelector<HTMLElement>('[data-slot="toast-popup"]')!;

it("shows the whole remote-unavailable reason with Retry: red rail, no inner scrollbar or clipping", async () => {
  const retry = vi.fn();
  const screen = await render(<ToastProvider />);
  try {
    showRemoteExecutionFailureToast({
      executionTargetId: "ssh:fit-content-test",
      check: {
        message:
          "The SSH settings for this alias are unsupported or changed. Review the alias configuration before retrying.",
        tip: "Open the SSH config for this alias, fix the unsupported option, then press Retry to connect again without losing the thread.",
      },
      retry,
    });
    await expect.element(screen.getByText("Remote project unavailable")).toBeVisible();
    await settle();
    const popup = card();
    expect(popup.hasAttribute("data-fit-content")).toBe(true);
    expect(popup.className).toContain("border-l-destructive");
    const message = popup.querySelector<HTMLElement>('[data-slot="toast-message"]')!;
    expect(message.scrollHeight).toBeLessThanOrEqual(message.clientHeight);
    const description = popup.querySelector<HTMLElement>('[data-slot="toast-description"]')!;
    expect(description.scrollWidth).toBeLessThanOrEqual(description.clientWidth);
    const outer = popup.getBoundingClientRect();
    const action = screen.getByRole("button", { name: "Retry" }).element().getBoundingClientRect();
    expect(action.bottom).toBeLessThanOrEqual(outer.bottom);
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    toastManager.close();
    await screen.unmount();
  }
});

it("keeps the default bounded card for toasts that do not opt in", async () => {
  const screen = await render(<ToastProvider />);
  try {
    toastManager.add({
      type: "error",
      title: "Bounded",
      description: Array.from({ length: 30 }, (_, i) => `Line ${i}`).join("\n"),
      timeout: 0,
    });
    await expect.element(screen.getByText("Bounded")).toBeVisible();
    await settle();
    expect(card().hasAttribute("data-fit-content")).toBe(false);
    expect(card().offsetHeight).toBe(120);
  } finally {
    toastManager.close();
    await screen.unmount();
  }
});
