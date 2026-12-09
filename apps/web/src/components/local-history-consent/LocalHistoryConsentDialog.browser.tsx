import "../../index.css";
import "./window.css";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { LocalHistoryConsentDialog } from "./LocalHistoryConsentDialog";

function bounds(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element.getBoundingClientRect();
}

describe("local history consent dialog", () => {
  it("uses the actual shared dialog and button components for both decisions", async () => {
    const onDecision = vi.fn();
    const screen = await render(<LocalHistoryConsentDialog onDecision={onDecision} />);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Show local history?" })).toBeVisible();
    await expect.element(page.getByText(/Message text isn’t saved or uploaded/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Close" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await page.getByRole("button", { name: "Show local history" }).click();
    expect(onDecision).toHaveBeenCalledExactlyOnceWith(true);
    await screen.unmount();
  });

  it("leaves the isolated host and backdrop transparent but keeps the dialog opaque", async () => {
    document.documentElement.setAttribute("data-local-history-window", "");
    const screen = await render(<LocalHistoryConsentDialog onDecision={vi.fn()} />);
    try {
      await expect.element(page.getByRole("dialog")).toBeVisible();
      for (const selector of ["html", "body", '[data-slot="dialog-backdrop"]']) {
        expect(getComputedStyle(document.querySelector(selector)!).backgroundColor).toBe(
          "rgba(0, 0, 0, 0)",
        );
      }
      expect(getComputedStyle(page.getByRole("dialog").element()).backgroundColor).not.toBe(
        "rgba(0, 0, 0, 0)",
      );
      const panel = bounds('[data-slot="dialog-popup"]');
      expect(panel.x).toBeCloseTo(0);
      expect(panel.y).toBeCloseTo(0);
      expect(panel.width).toBeCloseTo(window.innerWidth);
      expect(panel.height).toBeCloseTo(window.innerHeight);
    } finally {
      document.documentElement.removeAttribute("data-local-history-window");
      await screen.unmount();
    }
  });

  it("maps Cancel and the close button to denial", async () => {
    const onCancel = vi.fn();
    const canceled = await render(<LocalHistoryConsentDialog onDecision={onCancel} />);
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(onCancel).toHaveBeenCalledExactlyOnceWith(false);
    await canceled.unmount();

    const onClose = vi.fn();
    const closed = await render(<LocalHistoryConsentDialog onDecision={onClose} />);
    await page.getByRole("button", { name: "Close" }).click();
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false);
    await closed.unmount();
  });

  it.each([
    { width: 360, height: 260, zoom: "1" },
    { width: 840, height: 560, zoom: "2" },
  ])(
    "keeps title and footer visible at $width x $height, zoom $zoom",
    async ({ width, height, zoom }) => {
      await page.viewport(width, height);
      document.documentElement.style.zoom = zoom;
      const screen = await render(<LocalHistoryConsentDialog onDecision={vi.fn()} />);
      await expect.element(page.getByRole("dialog")).toBeVisible();

      const popup = bounds('[data-slot="dialog-popup"]');
      const footer = bounds('[data-slot="dialog-footer"]');
      const cancel = page.getByRole("button", { name: "Cancel" }).element().getBoundingClientRect();
      const accept = page
        .getByRole("button", { name: "Show local history" })
        .element()
        .getBoundingClientRect();
      expect(popup.top).toBeGreaterThanOrEqual(0);
      expect(popup.bottom).toBeLessThanOrEqual(height);
      expect(footer.bottom).toBeLessThanOrEqual(popup.bottom);
      expect(cancel.bottom).toBeLessThanOrEqual(footer.bottom);
      expect(accept.bottom).toBeLessThanOrEqual(footer.bottom);
      expect(cancel.left).toBeGreaterThanOrEqual(popup.left);
      expect(accept.right).toBeLessThanOrEqual(popup.right);
      document.documentElement.style.zoom = "1";
      await screen.unmount();
    },
  );
});
