import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

const mocks = vi.hoisted(() => ({
  install: vi.fn(async () => ({ outcome: "staged", message: "Agent staged" })),
  toast: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ server: { installRemoteAgent: mocks.install } }),
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { TransferInstallOffer, __transferInstallOfferTestUtils } from "./TransferInstallOffer";

function snapshot(overrides: Partial<TransferSnapshot> = {}): TransferSnapshot {
  return {
    transferId: "0123456789abcdef0123456789abcdef",
    state: "running",
    kind: "directSsh",
    executionTargetId: "ssh:target-a",
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
    ...overrides,
  };
}

describe("TransferInstallOffer", () => {
  it("shows from the persistent header surface with Transfers closed and stays dismissed on reopen", async () => {
    __transferInstallOfferTestUtils.reset();
    const snapshots = [snapshot({ bytesTotal: 65 * 1024 * 1024 })];
    const view = await render(
      <>
        <TransferInstallOffer snapshots={snapshots} />
        <div data-panel-open="false" />
      </>,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Not now" }));
    await view.rerender(
      <>
        <TransferInstallOffer snapshots={snapshots} />
        <div role="region" aria-label="Transfers">
          Transfers panel
        </div>
      </>,
    );
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await expect.element(page.getByText(/Install the bigbud agent/)).not.toBeInTheDocument();
  });

  it("offers only above 64 MiB, once per target, and keeps Not now from installing", async () => {
    __transferInstallOfferTestUtils.reset();
    const below = snapshot({ bytesTotal: 64 * 1024 * 1024 });
    const view = await render(<TransferInstallOffer snapshots={[below]} />);
    await expect.element(page.getByText(/Install the bigbud agent/)).not.toBeInTheDocument();
    await view.rerender(
      <TransferInstallOffer snapshots={[snapshot({ bytesTotal: 64 * 1024 * 1024 + 1 })]} />,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Not now" }));
    expect(mocks.install).not.toHaveBeenCalled();
    await view.rerender(
      <TransferInstallOffer
        snapshots={[
          snapshot({
            transferId: "1123456789abcdef0123456789abcdef",
            bytesTotal: 80 * 1024 * 1024,
          }),
        ]}
      />,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).not.toBeInTheDocument();
    await view.rerender(
      <TransferInstallOffer
        snapshots={[
          snapshot({
            transferId: "3123456789abcdef0123456789abcdef",
            executionTargetId: "ssh:target-b",
            bytesTotal: 65 * 1024 * 1024,
          }),
        ]}
      />,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).toBeVisible();
  });

  it("shows an oversize refusal remedy despite an earlier target notice; Install requires click", async () => {
    __transferInstallOfferTestUtils.reset();
    const view = await render(
      <TransferInstallOffer snapshots={[snapshot({ bytesTotal: 65 * 1024 * 1024 })]} />,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Not now" }));
    await view.rerender(
      <TransferInstallOffer
        snapshots={[
          snapshot({
            transferId: "2123456789abcdef0123456789abcdef",
            state: "failed",
            reason: "file.bin exceeds 256 MiB.",
          }),
        ]}
      />,
    );
    await expect.element(page.getByText(/Install the bigbud agent/)).toBeVisible();
    expect(mocks.install).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Install" }));
    await vi.waitFor(() =>
      expect(mocks.install).toHaveBeenCalledExactlyOnceWith({ executionTargetId: "ssh:target-a" }),
    );
  });
});
