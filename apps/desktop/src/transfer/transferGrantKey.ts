import { randomBytes } from "node:crypto";
import { clearPublishedDragCandidates } from "./transferDragRegistry";
import { clearPublishedGrantNonces } from "./transferPublishedAssertion";

let activeKey: Buffer | null = null;

export function rotateTransferGrantKey(): string {
  clearTransferGrantKey();
  activeKey = randomBytes(32);
  return activeKey.toString("hex");
}

export function getTransferGrantKeyHex(): string | null {
  return activeKey?.toString("hex") ?? null;
}

export function clearTransferGrantKey(): void {
  clearPublishedDragCandidates();
  clearPublishedGrantNonces();
  activeKey?.fill(0);
  activeKey = null;
}
