import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export type DesktopUpdateLaunchOutcome = "pending" | "installed" | "failed";

export interface DesktopUpdateLaunchReceipt {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly fromVersion: string;
  readonly expectedVersion: string;
  readonly operationId: string;
  readonly channel: string;
  readonly observedVersion: string | null;
  readonly outcome: DesktopUpdateLaunchOutcome;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly reportedAt: string | null;
  readonly error: string | null;
}

const MAX_RECEIPT_BYTES = 16_384;

function isReceipt(value: unknown): value is DesktopUpdateLaunchReceipt {
  if (!value || typeof value !== "object") return false;
  const receipt = value as Partial<DesktopUpdateLaunchReceipt>;
  return (
    receipt.schemaVersion === 1 &&
    typeof receipt.id === "string" &&
    typeof receipt.fromVersion === "string" &&
    typeof receipt.expectedVersion === "string" &&
    typeof receipt.operationId === "string" &&
    typeof receipt.channel === "string" &&
    (receipt.observedVersion === null || typeof receipt.observedVersion === "string") &&
    (receipt.outcome === "pending" ||
      receipt.outcome === "installed" ||
      receipt.outcome === "failed") &&
    typeof receipt.createdAt === "string" &&
    (receipt.resolvedAt === null || typeof receipt.resolvedAt === "string") &&
    (receipt.reportedAt === null || typeof receipt.reportedAt === "string") &&
    (receipt.error === null || typeof receipt.error === "string")
  );
}

async function persistReceipt(path: string, receipt: DesktopUpdateLaunchReceipt): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const text = JSON.stringify(receipt);
  if (Buffer.byteLength(text) > MAX_RECEIPT_BYTES) throw new Error("Update receipt exceeds limit.");
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(text, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const directoryHandle = await open(directory, "r").catch(() => null);
    if (directoryHandle) {
      try {
        await directoryHandle.sync().catch(() => undefined);
      } finally {
        await directoryHandle.close();
      }
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function readReceipt(path: string): Promise<DesktopUpdateLaunchReceipt | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (Buffer.byteLength(text) > MAX_RECEIPT_BYTES) throw new Error("Update receipt exceeds limit.");
  const value: unknown = JSON.parse(text);
  if (!isReceipt(value)) throw new Error("Update receipt is invalid.");
  return value;
}

export interface DesktopUpdateLaunchReceiptStore {
  readonly begin: (
    fromVersion: string,
    expectedVersion: string,
    operationId: string,
    channel: string,
  ) => Promise<DesktopUpdateLaunchReceipt>;
  readonly fail: (id: string) => Promise<DesktopUpdateLaunchReceipt | null>;
  readonly reconcile: (
    currentVersion: string,
    currentChannel: string,
  ) => Promise<DesktopUpdateLaunchReceipt | null>;
  readonly acknowledge: (id: string) => Promise<void>;
  readonly read: () => Promise<DesktopUpdateLaunchReceipt | null>;
}

export function createDesktopUpdateLaunchReceiptStore(
  path: string,
): DesktopUpdateLaunchReceiptStore {
  const write = (receipt: DesktopUpdateLaunchReceipt) => persistReceipt(path, receipt);

  return {
    begin: async (fromVersion, expectedVersion, operationId, channel) => {
      if (!operationId || operationId.length > 256 || !/^[a-zA-Z0-9._-]{1,32}$/.test(channel)) {
        throw new Error("Update receipt correlation is invalid.");
      }
      const existing = await readReceipt(path);
      if (existing && existing.reportedAt === null) {
        throw new Error("An update launch receipt is still awaiting reconciliation or delivery.");
      }
      const receipt: DesktopUpdateLaunchReceipt = {
        schemaVersion: 1,
        id: randomUUID(),
        fromVersion,
        expectedVersion,
        operationId,
        channel,
        observedVersion: null,
        outcome: "pending",
        createdAt: new Date().toISOString(),
        resolvedAt: null,
        reportedAt: null,
        error: null,
      };
      await write(receipt);
      return receipt;
    },
    fail: async (id) => {
      const current = await readReceipt(path);
      if (!current || current.id !== id || current.outcome !== "pending") return current;
      const receipt = {
        ...current,
        outcome: "failed" as const,
        resolvedAt: new Date().toISOString(),
        error: "The desktop update handoff failed; verify the installed version manually.",
      };
      await write(receipt);
      return receipt;
    },
    reconcile: async (currentVersion, currentChannel) => {
      const current = await readReceipt(path);
      if (!current || current.outcome !== "pending") return current;
      const installed =
        currentVersion === current.expectedVersion && currentChannel === current.channel;
      const receipt: DesktopUpdateLaunchReceipt = {
        ...current,
        observedVersion: currentVersion,
        outcome: installed ? "installed" : "failed",
        resolvedAt: new Date().toISOString(),
        error: installed
          ? null
          : "The expected update version and release channel were not observed on next launch.",
      };
      await write(receipt);
      return receipt;
    },
    acknowledge: async (id) => {
      const current = await readReceipt(path);
      if (!current || current.id !== id || current.outcome === "pending") return;
      await write({ ...current, reportedAt: new Date().toISOString() });
    },
    read: () => readReceipt(path),
  };
}
