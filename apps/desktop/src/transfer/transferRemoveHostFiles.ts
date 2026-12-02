import type { TransferGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { mintTransferGrant } from "./transferGrants";

export const REMOVE_HOST_FILES_CONFIRMATION =
  "Remove only bigbud-owned transfer staging files from this host? Published files will never be removed. Active jobs remain protected by the server.";

function isTargetId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.includes("\u0000") &&
    !value.includes("\r") &&
    !value.includes("\n")
  );
}

export async function confirmAndMintRemoveHostFilesGrant(
  rawTargetId: unknown,
  keyHex: string | null,
  confirm: (message: string) => Promise<boolean>,
): Promise<TransferGrant | null> {
  if (!isTargetId(rawTargetId) || !keyHex) return null;
  try {
    if (!(await confirm(REMOVE_HOST_FILES_CONFIRMATION))) return null;
    return mintTransferGrant(keyHex, {
      operation: "removeHostFiles",
      direction: "none",
      canonicalLocalPath: "",
      targetId: rawTargetId,
    });
  } catch {
    return null;
  }
}
