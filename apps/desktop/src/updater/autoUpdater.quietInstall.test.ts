import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopUpdateState } from "@bigbud/contracts";

const mocks = vi.hoisted(() => ({ getVersion: vi.fn(() => "1.0.0") }));
vi.mock("electron", () => ({ app: { getVersion: mocks.getVersion } }));

import type { UpdateInstallCoordinator } from "./autoUpdater.install";
import {
  beginQuietUpdateReceipt,
  configureQuietUpdateInstall,
  installDownloadedUpdateOnQuit,
  reconcileDesktopUpdateLaunchReceipt,
  releaseQuietUpdateReservation,
  reportDesktopUpdateLaunchReceipt,
  type QuietUpdateInstallContext,
  type QuietUpdateInstallDeps,
} from "./autoUpdater.quietInstall";
import { createDesktopUpdateLaunchReceiptStore } from "./updateLaunchReceipt";

const directories: string[] = [];
const downloadedState: DesktopUpdateState = {
  enabled: true,
  status: "downloaded",
  currentVersion: "1.0.0",
  platform: "darwin",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  isCodeSigned: true,
  availableVersion: "1.1.0",
  downloadedVersion: "1.1.0",
  downloadPercent: 100,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: true,
};

async function configure(
  options: {
    readonly authorized?: boolean;
    readonly withinWindow?: boolean;
    readonly busy?: boolean;
    readonly accepted?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly replaceOperationAfterReserve?: boolean;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "bigbud-quiet-update-"));
  directories.push(directory);
  const path = join(directory, "receipt.json");
  const release = vi.fn();
  const reportReceipt = vi.fn(async () => undefined);
  let operationId = "job-1";
  const reserveIdle = vi.fn(async () => {
    if (options.replaceOperationAfterReserve) operationId = "job-2";
    return options.busy ? null : release;
  });
  const installQuietly = vi.fn(async () => {
    await beginQuietUpdateReceipt();
    return { accepted: options.accepted ?? true, completed: false };
  });
  const coordinator = { installQuietly } as unknown as UpdateInstallCoordinator;
  const receipts: unknown[] = [];
  const context: QuietUpdateInstallContext = {
    getCoordinator: () => coordinator,
    getState: () => downloadedState,
    getIsQuitting: () => false,
    onReceiptState: (receipt) => receipts.push(receipt),
  };
  const deps: QuietUpdateInstallDeps = {
    receiptPath: path,
    platform: options.platform ?? "darwin",
    isAuthorized: () => options.authorized ?? true,
    getReceiptContext: () => ({ operationId, channel: "stable" }),
    isWithinWindow: () => options.withinWindow ?? true,
    reserveIdle,
    continueQuit: vi.fn(),
    reportReceipt,
  };
  configureQuietUpdateInstall(deps, context);
  return { path, release, reportReceipt, reserveIdle, installQuietly, receipts };
}

afterEach(async () => {
  mocks.getVersion.mockReturnValue("1.0.0");
  configureQuietUpdateInstall(undefined, {
    getCoordinator: () => null,
    getState: () => null,
    getIsQuitting: () => false,
    onReceiptState: () => undefined,
  });
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("quiet desktop update activation", () => {
  it("keeps Windows updates staged until quiet handoff is qualified", async () => {
    const h = await configure({ platform: "win32" });

    expect(await installDownloadedUpdateOnQuit()).toBe(false);
    expect(h.reserveIdle).not.toHaveBeenCalled();
    expect(h.installQuietly).not.toHaveBeenCalled();
  });

  it("revalidates the receipt operation after acquiring the idle reservation", async () => {
    const h = await configure({ replaceOperationAfterReserve: true });

    expect(await installDownloadedUpdateOnQuit()).toBe(false);
    expect(h.installQuietly).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledOnce();
    expect(await createDesktopUpdateLaunchReceiptStore(h.path).read()).toBeNull();
  });

  it("fails closed without current unattended authorization", async () => {
    const h = await configure({ authorized: false });

    expect(await installDownloadedUpdateOnQuit()).toBe(false);
    expect(h.reserveIdle).not.toHaveBeenCalled();
    expect(h.installQuietly).not.toHaveBeenCalled();
  });

  it("stays staged when idle reservation is unavailable or the window closes", async () => {
    const busy = await configure({ busy: true });
    expect(await installDownloadedUpdateOnQuit()).toBe(false);
    expect(busy.installQuietly).not.toHaveBeenCalled();

    const closedWindow = await configure({ withinWindow: false });
    expect(await installDownloadedUpdateOnQuit()).toBe(false);
    expect(closedWindow.reserveIdle).not.toHaveBeenCalled();
  });

  it("reconciles an unreported launch receipt when startup report is retried", async () => {
    const h = await configure();
    expect(await installDownloadedUpdateOnQuit()).toBe(true);
    mocks.getVersion.mockReturnValue("1.1.0");

    const [first, duplicate] = await Promise.all([
      reportDesktopUpdateLaunchReceipt(),
      reportDesktopUpdateLaunchReceipt(),
    ]);

    expect(first).toMatchObject({ outcome: "installed", observedVersion: "1.1.0" });
    expect(duplicate).toEqual(first);
    expect(h.reportReceipt).toHaveBeenCalledOnce();
  });

  it("writes before quiet handoff, reconciles launch, reports, then releases the fence", async () => {
    const h = await configure();

    expect(await installDownloadedUpdateOnQuit()).toBe(true);
    expect(await createDesktopUpdateLaunchReceiptStore(h.path).read()).toMatchObject({
      outcome: "pending",
      expectedVersion: "1.1.0",
      operationId: "job-1",
      channel: "stable",
    });
    expect(h.release).not.toHaveBeenCalled();
    releaseQuietUpdateReservation();
    expect(h.release).toHaveBeenCalledTimes(1);

    expect(await reconcileDesktopUpdateLaunchReceipt("1.1.0")).toMatchObject({
      outcome: "installed",
      observedVersion: "1.1.0",
    });
    await reportDesktopUpdateLaunchReceipt();
    expect(h.reportReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "installed", expectedVersion: "1.1.0" }),
    );
    expect(h.receipts).toHaveLength(1);
  });
});
