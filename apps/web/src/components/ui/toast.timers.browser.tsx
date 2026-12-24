import "~/index.css";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { ToastProvider, toastManager } from "./toast";
import { dismissToast } from "./toast.manager";
import { TOAST_DURATION_MS } from "./toast.policy";

const route = vi.hoisted(() => ({ current: null as string | null }));
vi.mock("@tanstack/react-router", () => ({ useParams: () => route.current }));

afterEach(() => {
  toastManager.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  route.current = null;
});

it("keeps loading until it settles, then applies the result duration and pauses on hover", async () => {
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const closed = vi.fn();
    const id = toastManager.add({
      title: "Working",
      type: "loading",
      timeout: 50,
      onClose: closed,
    });
    await expect.element(screen.getByText("Working")).toBeVisible();
    await vi.advanceTimersByTimeAsync(500);
    expect(closed).not.toHaveBeenCalled();
    // Shorter than the success duration, so the policy raises it to 5s.
    toastManager.update(id, { type: "success", title: "Done", timeout: 200 });
    await expect.element(screen.getByText("Done")).toBeVisible();
    const viewport = document.querySelector('[data-slot="toast-viewport"]')!;
    viewport.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(closed).not.toHaveBeenCalled();
    viewport.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
    await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS.success - 1);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("caps a loading toast that never settles and pauses its countdown on hover", async () => {
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const closed = vi.fn();
    toastManager.add({ title: "Stuck", type: "loading", timeout: 0, onClose: closed });
    await expect.element(screen.getByText("Stuck")).toBeVisible();
    await vi.advanceTimersByTimeAsync(1_000);
    const viewport = document.querySelector('[data-slot="toast-viewport"]')!;
    viewport.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS.loading);
    expect(closed).not.toHaveBeenCalled();
    viewport.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
    await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS.loading - 1_001);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("preserves the recovered toast visible-time budget across blur and thread unmounts", async () => {
  route.current = "active";
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const closed = vi.fn();
    toastManager.add({
      title: "Reconnected",
      type: "success",
      timeout: 0,
      onClose: closed,
      // Raised to the 5s success duration by the shared policy.
      data: { threadId: ThreadId.make("active"), dismissAfterVisibleMs: 1000 },
    });
    await expect.element(screen.getByText("Reconnected")).toBeVisible();
    await vi.advanceTimersByTimeAsync(300);
    focus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(closed).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(200);
    route.current = "other";
    await screen.rerender(<ToastProvider position="top-left" />);
    await vi.advanceTimersByTimeAsync(5000);
    expect(closed).not.toHaveBeenCalled();
    route.current = "active";
    await screen.rerender(<ToastProvider />);
    await expect.element(screen.getByText("Reconnected")).toBeVisible();
    await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS.success - 501);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("still times out overflow and hidden-thread cards instead of restarting their budgets on reveal", async () => {
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // Keep the loading cards' visible-time countdown paused for this test.
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const queuedClosed = vi.fn();
    const queuedRemoved = vi.fn();
    const hiddenClosed = vi.fn();
    const hiddenRemoved = vi.fn();
    toastManager.add({
      title: "Queued timer",
      timeout: 14_000,
      onClose: queuedClosed,
      onRemove: queuedRemoved,
    });
    for (let i = 0; i < 5; i++)
      toastManager.add({ title: `Persistent ${i}`, type: "loading", timeout: 50 });
    toastManager.add({
      title: "Hidden timer",
      timeout: 12_000,
      onClose: hiddenClosed,
      onRemove: hiddenRemoved,
      data: { threadId: ThreadId.make("other") },
    });
    await expect.element(screen.getByText("Persistent 4")).toBeVisible();
    const queued = screen
      .getByText("Queued timer")
      .element()
      .closest<HTMLElement>('[data-slot="toast-popup"]')!;
    expect(queued.inert).toBe(true);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(hiddenClosed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hiddenClosed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(queuedClosed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(queuedClosed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    await expect.poll(() => hiddenRemoved.mock.calls.length).toBe(1);
    await expect.poll(() => queuedRemoved.mock.calls.length).toBe(1);
    expect(
      document.querySelectorAll('[data-type="loading"][data-slot="toast-popup"]'),
    ).toHaveLength(5);
  } finally {
    await screen.unmount();
  }
});

it("keeps a persist-until-closed toast open indefinitely", async () => {
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const closed = vi.fn();
    const id = toastManager.add({
      title: "Question",
      type: "warning",
      data: { persistUntilClosed: true },
      onClose: closed,
    });
    await expect.element(screen.getByText("Question")).toBeVisible();
    await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS.warning * 100);
    expect(closed).not.toHaveBeenCalled();
    toastManager.close(id);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("runs onAutoDismiss only when its own visible-time countdown closes the toast", async () => {
  const screen = await render(<ToastProvider />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The toast arrives while the window is unfocused.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const onAutoDismiss = vi.fn();
    const add = (title: string) =>
      toastManager.add({
        title,
        type: "warning",
        timeout: 0,
        data: { dismissAfterVisibleMs: 30_000, onAutoDismiss },
      });
    add("Timed out");
    await expect.element(screen.getByText("Timed out")).toBeVisible();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onAutoDismiss).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(onAutoDismiss).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onAutoDismiss).toHaveBeenCalledOnce();

    const byOwner = add("Owner closed");
    await expect.element(screen.getByText("Owner closed")).toBeVisible();
    toastManager.close(byOwner);
    const byUser = add("User closed");
    await expect.element(screen.getByText("User closed")).toBeVisible();
    dismissToast(byUser);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onAutoDismiss).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("holds an onAutoDismiss countdown while the toast is queued behind the display limit", async () => {
  const screen = await render(<ToastProvider limit={1} />);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const onAutoDismiss = vi.fn();
    toastManager.add({
      title: "Queued request",
      type: "warning",
      timeout: 0,
      data: { dismissAfterVisibleMs: 15_000, onAutoDismiss },
    });
    await expect.element(screen.getByText("Queued request")).toBeVisible();
    const inFront = toastManager.add({ title: "Newer", data: { persistUntilClosed: true } });
    await expect.element(screen.getByText("Newer")).toBeVisible();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onAutoDismiss).not.toHaveBeenCalled();
    toastManager.close(inFront);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect.element(screen.getByText("Queued request")).toBeVisible();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(onAutoDismiss).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});
